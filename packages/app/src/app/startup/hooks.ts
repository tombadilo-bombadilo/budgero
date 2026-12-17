import { markAppUnlocked } from '@shared/lib/native/auto-lock';
import { requestBiometricOffer } from '@shared/lib/native/biometric-unlock';
import { useLingui } from '@lingui/react/macro';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useAuth as useClerkAuth } from '@clerk/clerk-react';
import { useConnectivity } from '@shared/hooks/useConnectivity';
import { ApiError } from '@shared/hooks/useApiClient';
import { useOptionalClerkAuth, useProfile } from '@entities/user/api/useAuth';
import { useSelfHostAuth } from '@shared/model/useSelfHostAuth';
import { getConnectivityService } from '@shared/runtime/connectivity-service';
import { offlineApi } from '@shared/api/api-client';
import { getBudgetSpacesQueryOptions } from '@features/budget-sharing/lib/workspaces/queries';
import { IS_SELF_HOSTABLE_BUILD } from '@shared/lib/env';
import { buildAuthRedirect } from '@shared/lib/auth-redirect';
import { getErrorMessage } from '@shared/lib/errors';
import { MasterPasswordManager } from '@shared/lib/crypto';
import { preloadSqlJs } from '@shared/lib/sql/preload-sql-js';
import {
  clearBiometricSecret,
  getBiometricStatus,
  unlockBiometricSecret,
} from '@shared/lib/native/capacitor';
import {
  readIntroAcknowledged,
  writeIntroAcknowledged,
} from '@features/onboarding/lib/onboarding-intro';
import { PASSWORD_CHANGED_REASON_KEY } from '@budgero/runtime';
import { useBudgets } from '@entities/budget/api/useBudgets';
import { useUiStore } from '@shared/store/useUiStore';
import {
  useActiveSpace,
  useActiveSpaceId,
  useAvailableSpaces,
  useRuntime,
} from '@shared/runtime/runtime-provider';
import { budgetsEqual, resolveBudgetGate } from '@shared/runtime/budget-gate';
import {
  canAccessApp,
  canCreateWorkspace,
  getUserAccessStatus,
  hasLockedSharedWorkspace,
  type AccessStatus,
} from '@shared/model/access';
import type { User } from '@shared/model/auth';
import type { BudgetSpaceSummary } from '@shared/model/budget-spaces';
import {
  getStoredDefaultBudgetId,
  clearStoredDefaultBudgetId,
} from '@shared/runtime/workspace-preferences';
import { handleAccountReset } from '@/app/service-guard/service-guard.utils';
import { isRecoveryRoute } from './policy';

import {
  OFFLINE_BOOT_GRACE_MS,
  OFFLINE_JWK_KEY,
  OFFLINE_ENTITLEMENT_KEY,
  ConnectivityMode,
  Jwk,
  readJSON,
  claimsGrantAccess,
  snapshotOnline,
  loadCachedSpaces,
  verifyOfflineEntitlement,
  isSetupOnlineSnapshot,
} from './offline-entitlement';

let cachedGateSnapshot: {
  resolved: boolean;
  isOffline: boolean;
  needsPassword: boolean;
  isFirstTimeSetup: boolean;
  profileId: string | null;
} | null = null;
let cachedInputs = { input: '', confirm: '' };

export interface AuthStartupSnapshot {
  status: 'loading' | 'auth_required' | 'access_blocked' | 'ready' | 'error';
  user: User | undefined;
  accessStatus: AccessStatus | null;
  canProceedOffline: boolean;
  accessBlockedMode?: 'shared-locked' | 'subscription-required';
  error?: string;
  redirectTo?: string;
}

export interface IntroStartupSnapshot {
  status: 'ready' | 'intro_required';
  acknowledgeIntro: () => void;
}

export interface MasterPasswordStartupSnapshot {
  status: 'loading' | 'required' | 'ready';
  isOffline: boolean;
  isFirstTimeSetup: boolean;
  inputPassword: string;
  setInputPassword: (value: string) => void;
  confirmPassword: string;
  setConfirmPassword: (value: string) => void;
  error: string;
  setError: (value: string) => void;
  submit: () => Promise<void>;
  promptForReentry: (message?: string) => void;
  showResetDialog: boolean;
  setShowResetDialog: (value: boolean) => void;
  resetConfirmation: string;
  setResetConfirmation: (value: string) => void;
  confirmReset: () => Promise<void>;
  isResetting: boolean;
  resetError: string | null;
  passwordChangedRemotely: boolean;
  /** Android app: the master password is stored behind the fingerprint. */
  biometricEnabled: boolean;
  isBiometricPending: boolean;
  unlockWithBiometric: () => Promise<void>;
}

export interface WorkspaceStartupSnapshot {
  status: 'loading' | 'required' | 'ready' | 'error';
  spacesQuery: UseQueryResult<BudgetSpaceSummary[]>;
  accessibleSpaces: BudgetSpaceSummary[];
  allowWorkspaceCreation: boolean;
  error?: string;
}

export interface BudgetStartupSnapshot {
  status: 'loading' | 'required' | 'blocked' | 'ready';
  canManageBudgets: boolean;
  alternativeWorkspaces: BudgetSpaceSummary[];
  workspaceName: string | null;
}

export function useAuthStartupSnapshot(): AuthStartupSnapshot {
  const { t } = useLingui();

  const location = useLocation();
  const queryClient = useQueryClient();
  const profileQuery = useProfile();
  const user = profileQuery.data;
  const { error } = profileQuery;
  const { isLoading } = profileQuery;
  const { isError } = profileQuery;
  const clerkAuth = useOptionalClerkAuth() as ReturnType<typeof useClerkAuth> | null;
  const isLoaded = clerkAuth?.isLoaded ?? true;
  const isSignedIn = clerkAuth?.isSignedIn ?? false;
  const selfHostToken = useSelfHostAuth((state) => state.token);
  const clearSelfHostSession = useSelfHostAuth((state) => state.clearSession);
  const [offlineAllowed, setOfflineAllowed] = useState<boolean | null>(IS_SELF_HOSTABLE_BUILD);
  const [connectivity, setConnectivity] = useState<ConnectivityMode>('unknown');
  const [authLoadTimeout, setAuthLoadTimeout] = useState(false);
  const tokenInvalidRef = useRef(false);
  const sessionExpired =
    error instanceof ApiError && (error.status === 401 || error.status === 403);

  // The connectivity probe itself is started app-wide by RuntimeProvider;
  // this only samples its snapshot on an interval.
  useEffect(() => {
    let cancelled = false;
    const update = () => {
      if (cancelled) return;
      setConnectivity(snapshotOnline() ? 'online' : 'offline');
    };
    update();
    const interval = window.setInterval(update, OFFLINE_BOOT_GRACE_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (IS_SELF_HOSTABLE_BUILD) return;
    let cancelled = false;
    void (async () => {
      try {
        const jwk = readJSON<Jwk>(OFFLINE_JWK_KEY);
        const token = localStorage.getItem(OFFLINE_ENTITLEMENT_KEY);
        if (!jwk || !token) {
          if (!cancelled) setOfflineAllowed(false);
          return;
        }
        const claims = await verifyOfflineEntitlement(token, jwk);
        if (!cancelled) {
          setOfflineAllowed(Boolean(claims && claimsGrantAccess(claims)));
        }
      } catch {
        if (!cancelled) setOfflineAllowed(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (IS_SELF_HOSTABLE_BUILD) return;
    const timer = window.setTimeout(() => setAuthLoadTimeout(true), 1500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (
      IS_SELF_HOSTABLE_BUILD ||
      !isError ||
      !error ||
      !clerkAuth?.signOut ||
      tokenInvalidRef.current
    ) {
      return;
    }
    if (sessionExpired) {
      tokenInvalidRef.current = true;
      void clerkAuth.signOut().catch((err) => {
        console.warn('[Startup] Failed to sign out after auth error', err);
      });
    }
  }, [clerkAuth, error, isError, sessionExpired]);

  // Nothing below needs the profile to start: the space list of a device
  // that has opened a workspace before, and the database engine. Load them
  // alongside the profile instead of after it. A device with no cached
  // workspace may be in onboarding, which creates the first one; its list is
  // loaded by the workspace gate, once setup is done.
  const profileLoading = profileQuery.isLoading;
  useEffect(() => {
    if (!profileLoading) return;
    preloadSqlJs();
    if (loadCachedSpaces().length === 0) return;
    void queryClient.prefetchQuery({ ...getBudgetSpacesQueryOptions(), retry: false });
  }, [profileLoading, queryClient]);

  useEffect(() => {
    if (IS_SELF_HOSTABLE_BUILD || !user) return;
    void (async () => {
      try {
        const [jwk, entitlement] = await Promise.all([
          offlineApi.getPubKey(),
          offlineApi.issueEntitlement(),
        ]);
        localStorage.setItem(OFFLINE_JWK_KEY, JSON.stringify(jwk));
        localStorage.setItem(OFFLINE_ENTITLEMENT_KEY, entitlement.token);
      } catch {
        /* no-op */
      }
    })();
  }, [user]);

  useEffect(() => {
    if (!IS_SELF_HOSTABLE_BUILD || !isError) return;
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      clearSelfHostSession();
    }
  }, [clearSelfHostSession, error, isError]);

  if (IS_SELF_HOSTABLE_BUILD) {
    if (!selfHostToken) {
      return {
        status: 'auth_required',
        user,
        accessStatus: null,
        canProceedOffline: false,
        redirectTo: buildAuthRedirect(location),
      };
    }

    if (connectivity === 'unknown') {
      return {
        status: 'loading',
        user,
        accessStatus: null,
        canProceedOffline: false,
      };
    }

    if (
      connectivity === 'offline' ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    ) {
      return {
        status: 'ready',
        user,
        accessStatus: null,
        canProceedOffline: true,
      };
    }

    // Still loading, or not even started: useProfile waits for the first
    // connectivity probe, and until then the query is idle (isLoading false)
    // with no user. Reporting "ready" here let the intro gate read a missing
    // profile as "no master password" and open onboarding (reload before
    // unlocking on a new device).
    if (isLoading || (!user && !isError)) {
      return {
        status: 'loading',
        user,
        accessStatus: null,
        canProceedOffline: false,
      };
    }

    if (isError) {
      const connectivityState = getConnectivityService().getState();
      if (sessionExpired) {
        return {
          status: 'auth_required',
          user,
          accessStatus: null,
          canProceedOffline: false,
          redirectTo: buildAuthRedirect(location),
        };
      }
      if (connectivityState.lastChecked > 0 && !connectivityState.apiReachable) {
        return {
          status: 'ready',
          user,
          accessStatus: null,
          canProceedOffline: true,
        };
      }
      return {
        status: 'error',
        user,
        accessStatus: null,
        canProceedOffline: false,
        error: getErrorMessage(error, t`Failed to load profile.`),
      };
    }

    return {
      status: 'ready',
      user,
      accessStatus: null,
      canProceedOffline: false,
    };
  }

  // Read the live probe result too: `connectivity` is sampled on a timer and
  // can lag behind it, which showed "Reconnect to verify your session" for a
  // moment before the unlock screen.
  const offlineNow =
    connectivity === 'offline' ||
    !snapshotOnline() ||
    (typeof navigator !== 'undefined' && navigator.onLine === false);
  const canProceedOffline = offlineAllowed === true && offlineNow;

  if (sessionExpired && isSignedIn) {
    return {
      status: 'loading',
      user,
      accessStatus: null,
      canProceedOffline: false,
    };
  }

  if (canProceedOffline) {
    return {
      status: 'ready',
      user,
      accessStatus: user ? getUserAccessStatus(user) : null,
      canProceedOffline: true,
    };
  }

  if (!isLoaded) {
    // The offline pass is still being checked: wait for it.
    if (authLoadTimeout && !snapshotOnline() && offlineAllowed !== null) {
      return {
        status: 'error',
        user,
        accessStatus: null,
        canProceedOffline: false,
        error: "You're offline. Reconnect to verify your session.",
      };
    }
    return {
      status: 'loading',
      user,
      accessStatus: null,
      canProceedOffline: false,
    };
  }

  if (!isSignedIn) {
    return {
      status: 'auth_required',
      user,
      accessStatus: null,
      canProceedOffline: false,
      redirectTo: buildAuthRedirect(location, { mode: 'signin' }),
    };
  }

  if (isLoading) {
    return {
      status: 'loading',
      user,
      accessStatus: null,
      canProceedOffline: false,
    };
  }

  if (isError || !user) {
    const state = getConnectivityService().getState();
    const networkIssue = state.lastChecked > 0 && !state.apiReachable;
    if (offlineAllowed === true && networkIssue) {
      return {
        status: 'ready',
        user,
        accessStatus: null,
        canProceedOffline: true,
      };
    }
    return {
      status: 'error',
      user,
      accessStatus: null,
      canProceedOffline: false,
      error:
        networkIssue && !offlineAllowed
          ? "You're offline. Reconnect to verify your session."
          : getErrorMessage(error, t`Unable to load user profile.`),
    };
  }

  const accessStatus = getUserAccessStatus(user);
  if (!canAccessApp(accessStatus) && !isRecoveryRoute(location.pathname)) {
    return {
      status: 'access_blocked',
      user,
      accessStatus,
      canProceedOffline: false,
      accessBlockedMode: hasLockedSharedWorkspace(accessStatus)
        ? 'shared-locked'
        : 'subscription-required',
    };
  }

  return {
    status: 'ready',
    user,
    accessStatus,
    canProceedOffline: false,
  };
}

/** The server's word that this account finished setup on some device. */
export function isAccountSetUp(
  profile: Pick<User, 'is_master_password_set' | 'onboarding_status'>
) {
  return Boolean(profile.is_master_password_set) || profile.onboarding_status === 'completed';
}

export function useIntroStartupSnapshot(
  enabled: boolean,
  profile: User | undefined
): IntroStartupSnapshot {
  const profileId = profile?.id ?? null;
  const introSessionKey = `${enabled ? 'enabled' : 'disabled'}:${profileId ?? 'anon'}`;
  const [acknowledgedSessionKey, setAcknowledgedSessionKey] = useState<string | null>(null);

  const introAcknowledged = useMemo(() => {
    if (!enabled) {
      return true;
    }
    return acknowledgedSessionKey === introSessionKey || readIntroAcknowledged(profileId);
  }, [acknowledgedSessionKey, enabled, introSessionKey, profileId]);

  const hasLocalMasterPassword = useMemo(() => {
    try {
      return MasterPasswordManager.hasPassword();
    } catch {
      return false;
    }
  }, []);

  const acknowledgeIntro = useCallback(() => {
    writeIntroAcknowledged(profileId);
    setAcknowledgedSessionKey(introSessionKey);
  }, [introSessionKey, profileId]);

  // Onboarding is only for an account the server says has not been set up.
  // Without a profile (offline, or not loaded yet) nothing is known, so the
  // master password gate decides (unlock, or a retry offline); a profile with
  // a master password or a completed onboarding never sees onboarding again.
  if (
    enabled &&
    !hasLocalMasterPassword &&
    !introAcknowledged &&
    profile !== undefined &&
    !isAccountSetUp(profile)
  ) {
    return {
      status: 'intro_required',
      acknowledgeIntro,
    };
  }

  return {
    status: 'ready',
    acknowledgeIntro,
  };
}

export function useMasterPasswordStartupSnapshot(
  enabled: boolean,
  profile: User | undefined
): MasterPasswordStartupSnapshot {
  const { t } = useLingui();

  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const connectivity = useConnectivity();
  const setupConnectivity = useMemo(
    () => ({
      apiReachable: connectivity.apiReachable,
      clerkToken: connectivity.clerkToken,
      lastChecked: connectivity.lastChecked,
      selfHostable: connectivity.selfHostable,
    }),
    [
      connectivity.apiReachable,
      connectivity.clerkToken,
      connectivity.lastChecked,
      connectivity.selfHostable,
    ]
  );
  const [status, setStatus] = useState<'loading' | 'required' | 'ready'>(
    enabled && !cachedGateSnapshot
      ? 'loading'
      : cachedGateSnapshot?.needsPassword
        ? 'required'
        : 'ready'
  );
  // The gate turns on (the profile arrived) before its effect has looked for
  // a password. Report "loading" from that very render: a "ready" left over
  // from the disabled state would let startup go on without a password.
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (wasEnabled !== enabled) {
    setWasEnabled(enabled);
    const resolvedForProfile =
      cachedGateSnapshot?.resolved && cachedGateSnapshot.profileId === (profile?.id ?? null);
    if (enabled && !resolvedForProfile) setStatus('loading');
  }
  const [isOffline, setIsOffline] = useState(cachedGateSnapshot?.isOffline ?? false);
  const [isFirstTimeSetup, setIsFirstTimeSetup] = useState(
    cachedGateSnapshot?.isFirstTimeSetup ?? false
  );
  const [inputPassword, setInputPasswordState] = useState(cachedInputs.input);
  const [confirmPassword, setConfirmPasswordState] = useState(cachedInputs.confirm);
  const [error, setError] = useState('');
  const [showResetDialog, setShowResetDialog] = useState(false);
  const [resetConfirmation, setResetConfirmation] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [isBiometricPending, setIsBiometricPending] = useState(false);
  // True once this session was unlocked by fingerprint: a later "invalid
  // master password" then means the stored copy is out of date.
  const unlockedByBiometricRef = useRef(false);
  const biometricAutoPromptedRef = useRef(false);
  const gateResolvedRef = useRef(Boolean(cachedGateSnapshot?.resolved));
  const gateAttemptRef = useRef(0);
  const prevProfileIdRef = useRef<string | null>(cachedGateSnapshot?.profileId ?? null);
  const [passwordChangedRemotely] = useState(() => {
    try {
      return localStorage.getItem(PASSWORD_CHANGED_REASON_KEY) === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!passwordChangedRemotely) return;
    try {
      localStorage.removeItem(PASSWORD_CHANGED_REASON_KEY);
    } catch {
      /* no-op */
    }
  }, [passwordChangedRemotely]);

  useEffect(() => {
    if (!enabled) return;
    const currentProfileId = profile?.id ?? null;
    if (prevProfileIdRef.current === currentProfileId) return;

    prevProfileIdRef.current = currentProfileId;
    gateResolvedRef.current = false;
    cachedGateSnapshot = null;
    cachedInputs = { input: '', confirm: '' };
    setStatus('loading');
    setIsOffline(false);
    setIsFirstTimeSetup(false);
    setInputPasswordState('');
    setConfirmPasswordState('');
    setError('');
  }, [enabled, profile?.id]);

  useEffect(() => {
    if (!enabled) {
      setStatus('ready');
      return;
    }
    if (gateResolvedRef.current) return;

    let cancelled = false;
    const attempt = gateAttemptRef.current + 1;
    gateAttemptRef.current = attempt;
    setStatus('loading');

    void (async () => {
      try {
        // A password kept on this device opens the gate on its own; only the
        // prompt below needs to know whether the server can be reached.
        const cachedKey = await (async () => {
          const timeoutPromise = new Promise<null>((_, reject) => {
            window.setTimeout(() => reject(new Error('mpw-get-timeout')), 1500);
          });
          try {
            return (await Promise.race([MasterPasswordManager.get(), timeoutPromise])) as
              string | null;
          } catch {
            return null;
          }
        })();

        if (cancelled || attempt !== gateAttemptRef.current) return;

        const snapshotProfileId = profile?.id ?? null;
        if (cachedKey) {
          cachedGateSnapshot = {
            resolved: true,
            isOffline: false,
            needsPassword: false,
            isFirstTimeSetup: false,
            profileId: snapshotProfileId,
          };
          setStatus('ready');
          setIsOffline(false);
          setIsFirstTimeSetup(false);
          setError('');
          gateResolvedRef.current = true;
          return;
        }

        // The prompt differs online and offline: wait for the first
        // connectivity probe (the effect runs again when it lands).
        if (!setupConnectivity.lastChecked) return;
        const onlineForSetup = await isSetupOnlineSnapshot(setupConnectivity);
        if (cancelled || attempt !== gateAttemptRef.current) return;

        let hasLocalState = false;
        try {
          hasLocalState = MasterPasswordManager.hasPassword();
        } catch {
          hasLocalState = false;
        }

        if (!onlineForSetup) {
          cachedGateSnapshot = {
            resolved: true,
            isOffline: true,
            needsPassword: true,
            isFirstTimeSetup: false,
            profileId: snapshotProfileId,
          };
          setIsOffline(true);
          setIsFirstTimeSetup(false);
          setStatus('required');
          gateResolvedRef.current = true;
          return;
        }

        if (hasLocalState || profile?.is_master_password_set) {
          cachedGateSnapshot = {
            resolved: true,
            isOffline: false,
            needsPassword: true,
            isFirstTimeSetup: false,
            profileId: snapshotProfileId,
          };
          setIsOffline(false);
          setIsFirstTimeSetup(false);
          setStatus('required');
          gateResolvedRef.current = true;
          return;
        }

        cachedGateSnapshot = {
          resolved: true,
          isOffline: false,
          needsPassword: true,
          isFirstTimeSetup: true,
          profileId: snapshotProfileId,
        };
        setIsOffline(false);
        setIsFirstTimeSetup(true);
        setStatus('required');
        gateResolvedRef.current = true;
      } finally {
        if (
          !cancelled &&
          attempt === gateAttemptRef.current &&
          cachedGateSnapshot &&
          !cachedGateSnapshot.needsPassword
        ) {
          setStatus('ready');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [enabled, setupConnectivity, profile?.id, profile?.is_master_password_set]);

  const setInputPassword = useCallback((value: string) => {
    cachedInputs.input = value;
    setInputPasswordState(value);
  }, []);

  const setConfirmPassword = useCallback((value: string) => {
    cachedInputs.confirm = value;
    setConfirmPasswordState(value);
  }, []);

  const promptForReentry = useCallback(
    (message?: string) => {
      MasterPasswordManager.clearSessionOnly();
      if (unlockedByBiometricRef.current) {
        // The fingerprint gave a password that no longer opens the data
        // (e.g. it was changed on another device). Drop the stored copy.
        unlockedByBiometricRef.current = false;
        setBiometricEnabled(false);
        void clearBiometricSecret();
      }
      cachedGateSnapshot = {
        resolved: true,
        isOffline,
        needsPassword: true,
        isFirstTimeSetup: false,
        profileId: profile?.id ?? null,
      };
      gateResolvedRef.current = true;
      setIsFirstTimeSetup(false);
      setStatus('required');
      setError(message ?? '');
    },
    [isOffline, profile?.id]
  );

  const submit = useCallback(async () => {
    setError('');

    if (!inputPassword.trim()) {
      setError(t`Master password is required`);
      return;
    }

    if (!isOffline && isFirstTimeSetup) {
      if (!confirmPassword.trim()) {
        setError(t`Please confirm your master password`);
        return;
      }
      if (inputPassword !== confirmPassword) {
        setError(t`Passwords do not match`);
        return;
      }
      if (inputPassword.length < 12) {
        setError(t`Master password must be at least 12 characters long`);
        return;
      }
      if (!/[A-Z]/.test(inputPassword)) {
        setError(t`Master password must contain at least one uppercase letter`);
        return;
      }
      if (!/[a-z]/.test(inputPassword)) {
        setError(t`Master password must contain at least one lowercase letter`);
        return;
      }
      if (!/\d/.test(inputPassword)) {
        setError(t`Master password must contain at least one number`);
        return;
      }
      if (!/[^A-Za-z0-9]/.test(inputPassword)) {
        setError(t`Master password must contain at least one special character`);
        return;
      }
    }

    const hasLocalState = (() => {
      try {
        return MasterPasswordManager.hasPassword();
      } catch {
        return false;
      }
    })();

    if (!isFirstTimeSetup && hasLocalState && MasterPasswordManager.canVerifyLocally()) {
      const valid = await MasterPasswordManager.verify(inputPassword);
      if (!valid) {
        setError(t`Invalid master password - please try again`);
        return;
      }
    }

    try {
      await MasterPasswordManager.store(inputPassword);
      cachedGateSnapshot = {
        resolved: true,
        isOffline,
        needsPassword: false,
        isFirstTimeSetup,
        profileId: profile?.id ?? null,
      };
      if (!isOffline && isFirstTimeSetup) {
        const { authApi } = await import('@shared/api/api-client');
        await authApi.setMasterPasswordStatus(true);
      }
      markAppUnlocked();
      // Android app: offer fingerprint unlock once, so the password need not
      // be typed every time.
      requestBiometricOffer();
      setStatus('ready');
      setError('');
    } catch (submissionError) {
      const message = String(getErrorMessage(submissionError, ''));
      setError(
        message.toLowerCase().includes('invalid master password')
          ? t`Invalid master password - please try again`
          : t`Failed to store master password`
      );
    }
  }, [confirmPassword, inputPassword, isFirstTimeSetup, isOffline, profile?.id, t]);

  const unlockWithBiometric = useCallback(async () => {
    if (isBiometricPending) return;
    setError('');
    setIsBiometricPending(true);
    try {
      const result = await unlockBiometricSecret({
        title: t`Unlock Budgero`,
        subtitle: t`Use your fingerprint in place of the master password`,
        cancel: t`Use master password`,
      });
      if (result.kind === 'canceled') return;
      if (result.kind === 'invalidated') {
        setBiometricEnabled(false);
        setError(
          t`Fingerprint unlock was turned off because the fingerprints on this phone changed. Enter your master password, then turn it on again in Settings.`
        );
        return;
      }
      if (result.kind === 'failed') {
        setError(t`Fingerprint unlock failed. Enter your master password.`);
        return;
      }

      let canVerify = false;
      try {
        canVerify = MasterPasswordManager.hasPassword() && MasterPasswordManager.canVerifyLocally();
      } catch {
        canVerify = false;
      }
      if (canVerify && !(await MasterPasswordManager.verify(result.secret))) {
        setBiometricEnabled(false);
        void clearBiometricSecret();
        setError(
          t`Your master password changed, so fingerprint unlock was turned off. Enter the new master password.`
        );
        return;
      }

      await MasterPasswordManager.store(result.secret);
      unlockedByBiometricRef.current = true;
      cachedGateSnapshot = {
        resolved: true,
        isOffline,
        needsPassword: false,
        isFirstTimeSetup: false,
        profileId: profile?.id ?? null,
      };
      markAppUnlocked();
      setStatus('ready');
    } catch {
      setError(t`Fingerprint unlock failed. Enter your master password.`);
    } finally {
      setIsBiometricPending(false);
    }
  }, [isBiometricPending, isOffline, profile?.id, t]);

  // Android app: when the unlock screen shows and a fingerprint copy exists,
  // ask for the fingerprint right away (once; after that there is a button).
  const awaitingPassword = status === 'required' && !isFirstTimeSetup;
  useEffect(() => {
    if (!enabled || !awaitingPassword) return;
    let cancelled = false;
    void getBiometricStatus().then((biometric) => {
      if (cancelled) return;
      setBiometricEnabled(biometric.enabled);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, awaitingPassword]);

  useEffect(() => {
    if (!biometricEnabled || !awaitingPassword || error) return;
    if (biometricAutoPromptedRef.current) return;
    biometricAutoPromptedRef.current = true;
    void unlockWithBiometric();
  }, [awaitingPassword, biometricEnabled, error, unlockWithBiometric]);

  const confirmReset = useCallback(async () => {
    setShowResetDialog(false);
    setResetConfirmation('');
    setResetError(null);
    setIsResetting(true);

    try {
      await handleAccountReset(runtime, queryClient);
    } catch (resetErr) {
      setResetError(getErrorMessage(resetErr, t`Failed to reset Budgero.`));
      setIsResetting(false);
    }
  }, [queryClient, runtime, t]);

  return {
    status,
    isOffline,
    isFirstTimeSetup,
    inputPassword,
    setInputPassword,
    confirmPassword,
    setConfirmPassword,
    error,
    setError,
    submit,
    promptForReentry,
    showResetDialog,
    setShowResetDialog,
    resetConfirmation,
    setResetConfirmation,
    confirmReset,
    isResetting,
    resetError,
    passwordChangedRemotely,
    biometricEnabled,
    isBiometricPending,
    unlockWithBiometric,
  };
}

export function useWorkspaceStartupSnapshot(
  enabled: boolean,
  accessStatus: AccessStatus | null,
  canProceedOffline: boolean
): WorkspaceStartupSnapshot {
  const { t } = useLingui();

  const cachedSpaces = useMemo(() => loadCachedSpaces(), []);
  const accessibleCachedSpaces = useMemo(
    () =>
      cachedSpaces.filter(
        (space) => space.invitation_status === 'accepted' && space.is_accessible !== false
      ),
    [cachedSpaces]
  );

  const spacesQuery = useQuery({
    ...getBudgetSpacesQueryOptions(),
    enabled: enabled && !canProceedOffline,
    retry: 1,
  });

  const liveAccessibleSpaces = useMemo(
    () =>
      (spacesQuery.data ?? []).filter(
        (space) => space.invitation_status === 'accepted' && space.is_accessible !== false
      ),
    [spacesQuery.data]
  );

  const allowWorkspaceCreation = IS_SELF_HOSTABLE_BUILD || canCreateWorkspace(accessStatus);
  const accessibleSpaces = spacesQuery.data ? liveAccessibleSpaces : accessibleCachedSpaces;

  if (!enabled || canProceedOffline) {
    return {
      status: 'ready',
      spacesQuery,
      accessibleSpaces,
      allowWorkspaceCreation,
    };
  }

  if (spacesQuery.isLoading) {
    return {
      status: 'loading',
      spacesQuery,
      accessibleSpaces,
      allowWorkspaceCreation,
    };
  }

  if (spacesQuery.isError && accessibleSpaces.length === 0) {
    return {
      status: 'error',
      spacesQuery,
      accessibleSpaces,
      allowWorkspaceCreation,
      error: getErrorMessage(spacesQuery.error, t`Failed to load workspaces.`),
    };
  }

  if (accessibleSpaces.length === 0) {
    return {
      status: 'required',
      spacesQuery,
      accessibleSpaces,
      allowWorkspaceCreation,
    };
  }

  return {
    status: 'ready',
    spacesQuery,
    accessibleSpaces,
    allowWorkspaceCreation,
  };
}

export function useBudgetStartupSnapshot(
  enabled: boolean,
  workspaceAccessibleSpaces: BudgetSpaceSummary[] = []
): BudgetStartupSnapshot {
  const { data: budgets, isLoading, isFetching, error, refetch } = useBudgets();

  // A failed budgets query otherwise dead-ends the gate: react-query stops
  // after its retries, the error never surfaces (nothing reads it), and the
  // splash spins forever ("Loading budgets…"). Log it and keep retrying —
  // transient causes (e.g. a service re-init window during a workspace
  // switch) heal on the next attempt.
  useEffect(() => {
    if (!enabled || !error || isFetching) return undefined;
    console.warn('[BudgetGate] budgets query failed; retrying', error);
    const timer = window.setTimeout(() => {
      void refetch();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [enabled, error, isFetching, refetch]);

  const activeSpace = useActiveSpace();
  const activeSpaceId = useActiveSpaceId();
  const availableSpaces = useAvailableSpaces();
  const { selectedBudget, setSelectedBudget } = useUiStore();
  const canManageBudgets = activeSpace?.role === 'owner';
  const spacesForResolution =
    workspaceAccessibleSpaces.length > 0 ? workspaceAccessibleSpaces : availableSpaces;
  const resolution = useMemo(
    () =>
      resolveBudgetGate({
        budgets,
        isPending: enabled && budgets == null && (isLoading || isFetching),
        candidateSelectedBudget: selectedBudget,
        storedDefaultBudgetId: getStoredDefaultBudgetId(),
        canManageBudgets: Boolean(canManageBudgets),
        availableSpaces: spacesForResolution,
        activeSpaceId,
      }),
    [
      activeSpaceId,
      budgets,
      canManageBudgets,
      enabled,
      isFetching,
      isLoading,
      selectedBudget,
      spacesForResolution,
    ]
  );

  useEffect(() => {
    if (!enabled || budgets == null) return;
    if (resolution.clearStoredDefault) {
      clearStoredDefaultBudgetId();
    }
    if (!budgetsEqual(selectedBudget, resolution.selectedBudget)) {
      setSelectedBudget(resolution.selectedBudget);
    }
  }, [
    budgets,
    enabled,
    resolution.clearStoredDefault,
    resolution.selectedBudget,
    selectedBudget,
    setSelectedBudget,
  ]);

  useEffect(() => {
    if (!enabled || budgets == null || budgets.length > 0) return;
    window.setTimeout(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }, 0);
  }, [budgets, enabled]);

  if (!enabled) {
    return {
      status: 'ready',
      canManageBudgets: false,
      alternativeWorkspaces: [],
      workspaceName: null,
    };
  }

  return {
    status: resolution.status,
    canManageBudgets: Boolean(canManageBudgets),
    alternativeWorkspaces: resolution.alternativeWorkspaces,
    workspaceName: activeSpace?.display_name || null,
  };
}
