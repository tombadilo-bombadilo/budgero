// Minimal Paddle.js (Paddle Billing v2) loader for the overlay checkout.
// Paddle.js must come from Paddle's CDN (it can't be bundled), so this only
// injects the script once and initializes it once per page load.

const PADDLE_JS_URL = 'https://cdn.paddle.com/paddle/v2/paddle.js';

export type PaddleEnvironment = 'sandbox' | 'production';

export interface PaddleConfig {
  clientToken: string;
  environment: PaddleEnvironment;
}

interface PaddleEvent {
  name?: string;
  data?: unknown;
}

interface PaddleCheckoutOpenOptions {
  transactionId?: string;
  settings?: {
    displayMode?: 'overlay' | 'inline';
    theme?: 'light' | 'dark';
    locale?: string;
    successUrl?: string;
    allowLogout?: boolean;
  };
}

interface PaddleGlobal {
  Environment: { set: (env: string) => void };
  Initialize: (options: { token: string; eventCallback?: (event: PaddleEvent) => void }) => void;
  Update: (options: { eventCallback?: (event: PaddleEvent) => void }) => void;
  Checkout: { open: (options: PaddleCheckoutOpenOptions) => void; close: () => void };
}

declare global {
  interface Window {
    Paddle?: PaddleGlobal;
  }
}

let scriptPromise: Promise<PaddleGlobal> | null = null;
let initializedToken: string | null = null;
let eventListener: ((event: PaddleEvent) => void) | null = null;

function loadScript(): Promise<PaddleGlobal> {
  if (window.Paddle) return Promise.resolve(window.Paddle);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<PaddleGlobal>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PADDLE_JS_URL;
    script.async = true;
    script.onload = () => {
      if (window.Paddle) resolve(window.Paddle);
      else reject(new Error('Paddle.js loaded without window.Paddle'));
    };
    script.onerror = () => {
      scriptPromise = null;
      script.remove();
      reject(new Error('Failed to load Paddle.js'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/**
 * Loads and initializes Paddle.js. Initializing also opens a checkout by
 * itself when the URL carries `_ptxn` (links in Paddle's emails).
 */
export async function initPaddle(
  config: PaddleConfig,
  onEvent?: (event: PaddleEvent) => void
): Promise<PaddleGlobal> {
  const paddle = await loadScript();
  eventListener = onEvent ?? null;
  if (initializedToken === null) {
    if (config.environment === 'sandbox') paddle.Environment.set('sandbox');
    paddle.Initialize({
      token: config.clientToken,
      eventCallback: (event) => eventListener?.(event),
    });
    initializedToken = config.clientToken;
  }
  return paddle;
}

function currentTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

/** Opens the overlay checkout for a server-created transaction. */
export async function openPaddleCheckout(
  config: PaddleConfig,
  transactionId: string,
  onEvent?: (event: PaddleEvent) => void
): Promise<void> {
  const paddle = await initPaddle(config, onEvent);
  paddle.Checkout.open({
    transactionId,
    settings: {
      displayMode: 'overlay',
      theme: currentTheme(),
      locale: navigator.language?.split('-')[0] || 'en',
      allowLogout: false,
    },
  });
}

/** Closes the overlay checkout, if one is open. */
export function closePaddleCheckout(): void {
  window.Paddle?.Checkout.close();
}
