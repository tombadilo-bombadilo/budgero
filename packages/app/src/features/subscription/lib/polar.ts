// Polar's embedded checkout: the checkout in a modal iframe on top of the
// app. The embed script must come from a CDN, so it's injected once, pinned
// to an exact version with an integrity hash.

const POLAR_EMBED_URL =
  'https://cdn.jsdelivr.net/npm/@polar-sh/checkout@0.6.0/dist/embed.global.js';
const POLAR_EMBED_INTEGRITY =
  'sha384-e96p3bMSNUJbavzl83jvbh/LCSQfSkbXCpnzovVeJvZR7Cs9PJEEIlJnmC3khotO';

interface PolarEmbedInstance {
  addEventListener: (
    event: 'success' | 'close' | 'loaded',
    listener: (event: Event) => void
  ) => void;
  close: () => void;
}

declare global {
  interface Window {
    Polar?: {
      EmbedCheckout: {
        create: (
          url: string,
          options?: { theme?: 'light' | 'dark' }
        ) => Promise<PolarEmbedInstance>;
      };
    };
  }
}

let scriptPromise: Promise<NonNullable<Window['Polar']>> | null = null;

function loadScript(): Promise<NonNullable<Window['Polar']>> {
  if (window.Polar) return Promise.resolve(window.Polar);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = POLAR_EMBED_URL;
    script.integrity = POLAR_EMBED_INTEGRITY;
    script.crossOrigin = 'anonymous';
    script.async = true;
    script.onload = () => {
      if (window.Polar) resolve(window.Polar);
      else reject(new Error('Polar embed loaded without window.Polar'));
    };
    script.onerror = () => {
      scriptPromise = null;
      script.remove();
      reject(new Error('Failed to load the Polar checkout'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

function currentTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

/**
 * Opens a Polar checkout session as a modal overlay. On success the overlay
 * closes and onComplete runs; Polar's own redirect to the success URL is
 * cancelled, so the app moves on without a full page reload.
 */
export async function openPolarCheckout({
  checkoutUrl,
  onComplete,
}: {
  checkoutUrl: string;
  onComplete?: () => void;
}): Promise<void> {
  const polar = await loadScript();
  const checkout = await polar.EmbedCheckout.create(checkoutUrl, { theme: currentTheme() });
  checkout.addEventListener('success', (event) => {
    event.preventDefault();
    checkout.close();
    onComplete?.();
  });
}
