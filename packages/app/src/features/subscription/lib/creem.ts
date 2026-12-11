// Creem's hosted checkout, opened as a full page in this tab.
//
// It is NOT embedded in an iframe: inside one, banks refused payments that
// the same card passed on the full page (3-D Secure failures and issuer
// declines, 2026-12-09). After payment Creem returns to the checkout's
// success URL, /subscription/success.

import { i18n } from '@lingui/core';

function currentTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

/**
 * The checkout page URL with the app's theme and language. The language is
 * the app's, not the browser's: someone who set Budgero to German pays in
 * German even on an English browser.
 */
export function creemCheckoutPageUrl(
  checkoutUrl: string,
  theme: 'light' | 'dark',
  locale: string | undefined
): string {
  const url = new URL(checkoutUrl);
  url.searchParams.set('theme', theme);
  if (locale) url.searchParams.set('locale', locale);
  return url.toString();
}

/** Leaves the app for Creem's checkout page. */
export function openCreemCheckout(checkoutUrl: string): void {
  const locale = i18n.locale || navigator.language || undefined;
  window.location.assign(creemCheckoutPageUrl(checkoutUrl, currentTheme(), locale));
}
