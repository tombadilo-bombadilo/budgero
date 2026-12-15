import { Trans, useLingui } from '@lingui/react/macro';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Fingerprint, Lock } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useLogout } from '@entities/user/api/useAuth';
import { MasterPasswordManager } from '@shared/lib/crypto';
import { haptic } from '@shared/lib/haptics';
import { requestBiometricOffer } from '@shared/lib/native/biometric-unlock';
import { markAppHidden, markAppUnlocked, shouldAutoLock } from '@shared/lib/native/auto-lock';
import {
  getBiometricStatus,
  isNativeApp,
  unlockBiometricSecret,
} from '@shared/lib/native/capacitor';
import { Button } from '@shared/ui/button';
import { Label } from '@shared/ui/label';
import { PasswordInput } from '@shared/ui/password-input';

/** True when `candidate` is the master password of the unlocked session. */
async function isMasterPassword(candidate: string): Promise<boolean> {
  const current = await MasterPasswordManager.get();
  if (current !== null) return current === candidate;
  return MasterPasswordManager.verify(candidate);
}

function AppLock() {
  const { t } = useLingui();
  const logout = useLogout();
  const [locked, setLocked] = useState(false);
  const [biometric, setBiometric] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lockedRef = useRef(false);
  // The fingerprint prompt can pause the page; that must not count as "the
  // app went to the background".
  const promptingRef = useRef(false);

  const unlock = useCallback(() => {
    markAppUnlocked();
    lockedRef.current = false;
    setLocked(false);
    setPassword('');
    setError('');
    haptic('success');
  }, []);

  const askFingerprint = useCallback(async () => {
    if (promptingRef.current) return;
    promptingRef.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await unlockBiometricSecret({
        title: t`Unlock Budgero`,
        subtitle: t`Use your fingerprint in place of the master password`,
        cancel: t`Use master password`,
      });
      if (result.kind === 'canceled') return;
      if (result.kind === 'invalidated') {
        setBiometric(false);
        setError(
          t`Fingerprint unlock was turned off because the fingerprints on this phone changed. Enter your master password, then turn it on again in Settings.`
        );
        return;
      }
      if (result.kind === 'ok' && (await isMasterPassword(result.secret))) {
        unlock();
        return;
      }
      setError(t`Fingerprint unlock failed. Enter your master password.`);
    } catch {
      setError(t`Fingerprint unlock failed. Enter your master password.`);
    } finally {
      setBusy(false);
      // The page can report "hidden" a moment after the prompt closes.
      window.setTimeout(() => {
        promptingRef.current = false;
      }, 500);
    }
  }, [t, unlock]);

  const lockIfDue = useCallback(async () => {
    if (!lockedRef.current) {
      if (!shouldAutoLock()) return;
      // Nothing to protect while the startup screen still asks for the
      // master password: that screen is the lock.
      const unlockedSession = await MasterPasswordManager.get().catch(() => null);
      if (unlockedSession === null) return;
      lockedRef.current = true;
      setLocked(true);
    }
    const status = await getBiometricStatus();
    setBiometric(status.enabled);
    if (status.enabled && lockedRef.current) void askFingerprint();
  }, [askFingerprint]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (!lockedRef.current && !promptingRef.current) markAppHidden();
        return;
      }
      if (!promptingRef.current) void lockIfDue();
    };
    // Also covers a cold start with a remembered master password.
    void lockIfDue();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [lockIfDue]);

  const submit = async () => {
    if (busy || !password) return;
    setBusy(true);
    setError('');
    try {
      if (await isMasterPassword(password)) {
        unlock();
        requestBiometricOffer();
      } else {
        haptic('error');
        setError(t`Invalid master password - please try again`);
      }
    } catch {
      setError(t`Invalid master password - please try again`);
    } finally {
      setBusy(false);
    }
  };

  // A Radix dialog, so it takes focus and input from any dialog or drawer
  // that was open when the app locked.
  return (
    <DialogPrimitive.Root open={locked}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          className="fixed inset-0 z-[1000] flex items-center justify-center bg-background p-6 outline-none pointer-events-auto"
        >
          <div className="w-full max-w-sm space-y-6">
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                <Lock className="h-5 w-5" />
              </div>
              <DialogPrimitive.Title className="text-lg font-semibold">
                <Trans>Budgero is locked</Trans>
              </DialogPrimitive.Title>
            </div>
            {biometric ? (
              <Button
                type="button"
                className="w-full"
                disabled={busy}
                onClick={() => void askFingerprint()}
              >
                <Fingerprint className="mr-2 h-4 w-4" />
                <Trans>Unlock with fingerprint</Trans>
              </Button>
            ) : null}
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="app-lock-master-password">
                  <Trans>Master Password</Trans>
                </Label>
                <PasswordInput
                  id="app-lock-master-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={t`Enter your master password`}
                  autoComplete="off"
                />
              </div>
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button
                type="submit"
                variant={biometric ? 'outline' : 'default'}
                className="w-full"
                disabled={busy || !password}
              >
                <Trans>Unlock</Trans>
              </Button>
            </form>
            <Button
              type="button"
              variant="ghost"
              className="w-full text-muted-foreground"
              onClick={() => {
                markAppUnlocked();
                logout.mutate();
              }}
            >
              <Trans>Sign Out</Trans>
            </Button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Android app: the lock screen for "Lock after" (Settings → Security). */
export function AppLockOverlay() {
  return isNativeApp() ? <AppLock /> : null;
}
