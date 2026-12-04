// Creem's overlay checkout (@creem_io/embed): the hosted checkout in a modal
// iframe on top of the app. Loaded on demand, only when a Creem checkout opens.

import { i18n } from '@lingui/core';

interface CreemOverlayOptions {
  checkoutUrl: string;
  /** Fired when payment completes, after the overlay has closed. */
  onComplete?: () => void;
}

function currentTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

/**
 * Opens a Creem checkout session as a modal overlay. On completion the
 * overlay closes and the user stays where they are: closing it also cancels
 * the embed's own redirect to the checkout's success URL (it navigates the
 * whole page there 3 s after payment otherwise).
 */
export async function openCreemCheckout({
  checkoutUrl,
  onComplete,
}: CreemOverlayOptions): Promise<void> {
  const { CreemEmbedCheckout } = await import('@creem_io/embed');
  let handle: { close: () => void } | null = null;
  let completed = false;
  handle = await CreemEmbedCheckout.create({
    checkoutUrl,
    theme: currentTheme(),
    // The app's language, not the browser's: someone who set Budgero to
    // German pays in German even on an English browser.
    locale: i18n.locale || navigator.language || undefined,
    onComplete: () => {
      completed = true;
      handle?.close();
      onComplete?.();
    },
  });
  // Completion before create() resolved (its ready fallback timed out).
  if (completed) handle.close();
}
