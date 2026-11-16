// Creem's overlay checkout (@creem_io/embed): the hosted checkout in a modal
// iframe on top of the app. Loaded on demand, only when a Creem checkout opens.

interface CreemOverlayOptions {
  checkoutUrl: string;
  /** Fired when payment completes. Creem then navigates to the success URL itself. */
  onComplete?: () => void;
}

function currentTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

/** Opens a Creem checkout session as a modal overlay. */
export async function openCreemCheckout({
  checkoutUrl,
  onComplete,
}: CreemOverlayOptions): Promise<void> {
  const { CreemEmbedCheckout } = await import('@creem_io/embed');
  await CreemEmbedCheckout.create({
    checkoutUrl,
    theme: currentTheme(),
    locale: navigator.language || undefined,
    onComplete: () => onComplete?.(),
  });
}
