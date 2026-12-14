import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { useClerk } from '@clerk/clerk-react';
import { Loader2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Alert, AlertDescription } from '@shared/ui/alert';
import { Button } from '@shared/ui/button';
import { nativeGoogleSignIn } from '@shared/lib/native/capacitor';

/** Only same-app paths, so a crafted `next` can't send the person elsewhere. */
function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

const API_BASE: string = import.meta.env.VITE_API_BASE_URL || '/api/v1';

/** The server checks the Google ID token and returns a one-time Clerk sign-in ticket. */
async function exchangeGoogleToken(idToken: string): Promise<string> {
  const response = await fetch(`${API_BASE}/auth/native/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken }),
  });
  if (!response.ok) throw new Error(`google token exchange failed: ${response.status}`);
  const { ticket } = (await response.json()) as { ticket?: string };
  if (!ticket) throw new Error('google token exchange returned no ticket');
  return ticket;
}

/**
 * Google sign-in for the Android app. Google refuses to sign in inside a
 * WebView, so the app shows Android's own Google account picker. Clerk
 * refuses that Google ID token from an app, so the server checks it and
 * returns a Clerk sign-in ticket for the account with that email (a new
 * account when there is none). The session lands in this page's Clerk client
 * like any web sign-in.
 */
export function NativeGoogleSignIn({ next }: { next: string | null }) {
  const { t } = useLingui();
  const clerk = useClerk();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await nativeGoogleSignIn();
      if (result.kind === 'canceled') return;
      if (result.kind === 'no-account') {
        setError(
          t`No Google account was found on this phone. Add one in Android settings, or sign in with your email.`
        );
        return;
      }
      const ticket = await exchangeGoogleToken(result.idToken);
      const signIn = await clerk.client?.signIn.create({ strategy: 'ticket', ticket });
      if (signIn?.status !== 'complete' || !signIn.createdSessionId) {
        throw new Error(`sign-in status ${signIn?.status ?? 'unknown'}`);
      }
      await clerk.setActive({ session: signIn.createdSessionId });
      await navigate(safeNext(next), { replace: true });
    } catch (err) {
      console.warn('[NativeGoogleSignIn] failed', err);
      setError(t`Google sign-in did not finish. Try again, or sign in with your email.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={busy || !clerk.loaded}
        onClick={() => void start()}
      >
        {busy ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <img src="https://img.clerk.com/static/google.svg" alt="" className="size-4" />
        )}
        <Trans>Continue with Google</Trans>
      </Button>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
