/**
 * Access to the Android app shell (Capacitor) from the web app.
 *
 * The app loads my.budgero.app inside a native WebView, and Capacitor injects
 * `window.Capacitor` with proxies for the native plugins. The web bundle does
 * not depend on @capacitor/* packages: on the web these helpers report "not
 * native" and do nothing.
 */

interface GoogleSignInPlugin {
  signIn(): Promise<{ idToken: string }>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: { GoogleSignIn?: GoogleSignInPlugin };
}

function capacitor(): CapacitorGlobal | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { Capacitor?: CapacitorGlobal }).Capacitor;
}

/** True inside the Budgero Android app. */
export function isNativeApp(): boolean {
  return capacitor()?.isNativePlatform?.() === true;
}

/** True when the app shell offers native Sign in with Google. */
export function hasNativeGoogleSignIn(): boolean {
  return isNativeApp() && !!capacitor()?.Plugins?.GoogleSignIn;
}

export type NativeGoogleSignInResult =
  { kind: 'token'; idToken: string } | { kind: 'canceled' } | { kind: 'no-account' };

/**
 * Shows Android's Google account picker (Credential Manager) and returns a
 * Google ID token for Clerk. Throws on any other failure.
 */
export async function nativeGoogleSignIn(): Promise<NativeGoogleSignInResult> {
  const plugin = capacitor()?.Plugins?.GoogleSignIn;
  if (!plugin) throw new Error('Native Google sign-in is not available');
  try {
    const { idToken } = await plugin.signIn();
    return { kind: 'token', idToken };
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'CANCELED') return { kind: 'canceled' };
    if (code === 'NO_CREDENTIAL') return { kind: 'no-account' };
    throw error;
  }
}
