import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { useSignIn, useSignUp } from '@clerk/clerk-react';
import { Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@shared/ui/alert';
import { Button } from '@shared/ui/button';
import { NATIVE_SSO_CALLBACK_URL, openNativeAuthSession } from '@shared/lib/native/capacitor';

/** Only same-app paths, so a crafted `next` can't send the person elsewhere. */
function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

/**
 * Google sign-in for the Android app. Google refuses to sign in inside a
 * WebView, and Clerk's own button would hand the flow to Chrome, which has
 * none of the app's Clerk state. Instead the flow runs in a Custom Tab and
 * returns through the app's deep link with a nonce that finishes the sign-in
 * here (the same flow as Clerk's Expo SDK).
 */
export function NativeGoogleSignIn({ next }: { next: string | null }) {
  const { t } = useLingui();
  const { isLoaded: signInLoaded, signIn, setActive } = useSignIn();
  const { isLoaded: signUpLoaded, signUp } = useSignUp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    if (!signInLoaded || !signUpLoaded) return;
    setBusy(true);
    setError(null);
    try {
      const attempt = await signIn.create({
        strategy: 'oauth_google',
        redirectUrl: NATIVE_SSO_CALLBACK_URL,
      });
      const externalUrl = attempt.firstFactorVerification.externalVerificationRedirectURL;
      if (!externalUrl) throw new Error('Clerk returned no Google sign-in URL');

      const callback = await openNativeAuthSession(externalUrl.toString(), NATIVE_SSO_CALLBACK_URL);
      if (!callback) return; // closed by the person

      const nonce = new URL(callback).searchParams.get('rotating_token_nonce') ?? '';
      const result = await attempt.reload({ rotatingTokenNonce: nonce });
      const redirectUrl = safeNext(next);

      if (result.status === 'complete' && result.createdSessionId) {
        await setActive({ session: result.createdSessionId, redirectUrl });
        return;
      }
      // A Google account with no Budgero account yet: continue as a sign-up.
      if (result.firstFactorVerification.status === 'transferable') {
        const created = await signUp.create({ transfer: true });
        if (created.status === 'complete' && created.createdSessionId) {
          await setActive({ session: created.createdSessionId, redirectUrl });
          return;
        }
      }
      setError(t`Google sign-in did not finish. Try again, or sign in with your email.`);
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
        disabled={busy || !signInLoaded || !signUpLoaded}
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
