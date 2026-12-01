/**
 * Access to the Android app shell (Capacitor) from the web app.
 *
 * The app loads my.budgero.app inside a native WebView, and Capacitor injects
 * `window.Capacitor` with proxies for the native plugins. The web bundle does
 * not depend on @capacitor/* packages: on the web these helpers return
 * "not native" and do nothing.
 */

type Listener = { remove: () => Promise<void> };
// Through the injected bridge, addListener may return the handle itself or a
// promise of it, depending on the plugin.
type ListenerResult = Listener | Promise<Listener>;

interface BrowserPlugin {
  open(options: { url: string }): Promise<void>;
  close(): Promise<void>;
  addListener(event: 'browserFinished', cb: () => void): ListenerResult;
}

interface AppPlugin {
  addListener(event: 'appUrlOpen', cb: (data: { url: string }) => void): ListenerResult;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: { Browser?: BrowserPlugin; App?: AppPlugin };
}

function capacitor(): CapacitorGlobal | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { Capacitor?: CapacitorGlobal }).Capacitor;
}

/** True inside the Budgero Android app. */
export function isNativeApp(): boolean {
  return capacitor()?.isNativePlatform?.() === true;
}

/** Deep link the app registers for the end of a browser sign-in. */
export const NATIVE_SSO_CALLBACK_URL = 'app.budgero.mobile://sso-callback';

/**
 * Opens `url` in an in-app browser tab (Chrome Custom Tab) and waits for the
 * app to be reopened through a link starting with `callbackUrl`.
 * Resolves with that link, or null when the person closes the tab.
 */
export async function openNativeAuthSession(
  url: string,
  callbackUrl: string
): Promise<string | null> {
  const plugins = capacitor()?.Plugins;
  const browser = plugins?.Browser;
  const app = plugins?.App;
  if (!browser || !app) throw new Error('Native browser is not available');

  return new Promise<string | null>((resolve, reject) => {
    let settled = false;
    const listeners: ListenerResult[] = [];
    const removeListeners = () => {
      for (const listener of listeners) {
        void Promise.resolve(listener)
          .then((l) => l.remove())
          .catch(() => undefined);
      }
    };
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      removeListeners();
      resolve(result);
    };

    listeners.push(
      app.addListener('appUrlOpen', ({ url: opened }) => {
        if (!opened.startsWith(callbackUrl)) return;
        void browser.close().catch(() => undefined);
        finish(opened);
      })
    );
    // The tab also reports "finished" when the deep link brings the app back,
    // sometimes before appUrlOpen arrives: give the link a moment to win.
    listeners.push(
      browser.addListener('browserFinished', () => {
        setTimeout(() => finish(null), 1500);
      })
    );

    browser.open({ url }).catch((error: unknown) => {
      if (settled) return;
      settled = true;
      removeListeners();
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
}
