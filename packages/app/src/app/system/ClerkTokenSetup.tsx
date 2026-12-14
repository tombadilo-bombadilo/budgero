import { useAuth, useClerk, useUser } from '@clerk/clerk-react';
import { useEffect, useCallback, useRef } from 'react';
import { noteTokenMiss, setGlobalTokenGetter } from '@shared/lib/clerk-token-manager';
import { getConnectivityService } from '@shared/runtime/connectivity-service';
import { getRuntime } from '@shared/runtime/global';
import { isServerKnownUnreachable } from '@shared/runtime/server-reachability';

/** Extended Clerk instance with optional internal methods */
interface ClerkWithInternalMethods {
  loadClerkJS?: () => Promise<void>;
  load?: () => Promise<void>;
  reload?: () => Promise<void>;
}

/**
 * Longest wait for Clerk to hand out a token. Offline or on a stalled
 * network Clerk can take long to give up; callers then go on without one.
 */
const TOKEN_TIMEOUT_MS = 8000;

export function ClerkTokenSetup({ children }: { children: React.ReactNode }) {
  const { getToken, isSignedIn } = useAuth();
  const signedInRef = useRef(isSignedIn);
  signedInRef.current = isSignedIn;
  const clerk = useClerk();
  const { user } = useUser();
  const replayingRef = useRef(false);
  const lastReloadAttempt = useRef(0);

  const fetchToken = useCallback(
    async (options?: {
      ensureClerkReady?: boolean;
      forceUserReload?: boolean;
      forceFreshToken?: boolean;
    }) => {
      // No API health check here: a slow /health (a big upload on the same
      // link) used to make this return null, and the request then went out
      // without a token and got a 401 (lost onboarding and heartbeat writes).
      // The recovery path (ensureClerkReady) runs after the server answered
      // again; every other caller must not wait for Clerk on a dead connection.
      if (!options?.ensureClerkReady && isServerKnownUnreachable()) {
        noteTokenMiss('offline');
        return null;
      }
      try {
        if (options?.ensureClerkReady) {
          const needsReload = !clerk.loaded || clerk.status !== 'ready';
          if (needsReload && Date.now() - lastReloadAttempt.current > 5000) {
            lastReloadAttempt.current = Date.now();
            try {
              const clerkInternal = clerk as unknown as ClerkWithInternalMethods;
              if (typeof clerkInternal?.loadClerkJS === 'function') {
                await clerkInternal.loadClerkJS();
              } else if (typeof clerkInternal.reload === 'function') {
                await clerkInternal.reload();
              } else if (typeof clerkInternal?.load === 'function') {
                await clerkInternal.load();
              }
            } catch (error) {
              console.warn('[ClerkTokenSetup] Clerk load failed', error);
            }
          }
        }

        if (options?.forceUserReload && typeof user?.reload === 'function') {
          try {
            await user.reload();
          } catch (error) {
            console.warn('[ClerkTokenSetup] Failed to reload user', error);
          }
        }

        let timer: ReturnType<typeof setTimeout> | undefined;
        const timedOut = new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), TOKEN_TIMEOUT_MS);
        });
        const token = await Promise.race([
          getToken({
            template: 'budgero_jwt',
            skipCache: options?.forceFreshToken === true,
          }),
          timedOut,
        ]).finally(() => clearTimeout(timer));
        if (token === 'timeout') {
          noteTokenMiss('clerk_timeout');
          return null;
        }
        if (!token) noteTokenMiss('clerk_null');
        return token ?? null;
      } catch {
        noteTokenMiss('clerk_error');
        return null;
      }
    },
    [clerk, getToken, user]
  );

  useEffect(() => {
    // Set up the global token getter for non-hook contexts
    // Make it resilient to offline mode - don't let Clerk failures block initialization
    setGlobalTokenGetter(
      async () => fetchToken({ ensureClerkReady: false, forceFreshToken: false }),
      () => signedInRef.current === true
    );
    // Auth state changed: a sync socket waiting for a token can retry now.
    getRuntime()?.notifyAuthChanged();
  }, [fetchToken]);

  useEffect(() => {
    const cs = getConnectivityService();
    const off = cs.addListener(async (state) => {
      if (!state.apiReachable || state.clerkToken || replayingRef.current) return;
      replayingRef.current = true;
      try {
        const token = await fetchToken({
          ensureClerkReady: true,
          forceUserReload: true,
          forceFreshToken: true,
        });
        if (token) {
          // Kick the connectivity service to re-evaluate with the fresh token
          cs.refresh();
          getRuntime()?.notifyAuthChanged();
        }
      } finally {
        replayingRef.current = false;
      }
    });
    return () => off();
  }, [fetchToken]);

  return <>{children}</>;
}
