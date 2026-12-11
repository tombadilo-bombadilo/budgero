import { describe, expect, it } from 'vitest';
import { creemCheckoutPageUrl } from './creem';

const CHECKOUT = 'https://www.creem.io/checkout/prod_1/ch_1';

describe('creemCheckoutPageUrl', () => {
  it('adds the theme and the language', () => {
    expect(creemCheckoutPageUrl(CHECKOUT, 'dark', 'de')).toBe(`${CHECKOUT}?theme=dark&locale=de`);
  });

  it('leaves the language out when there is none', () => {
    expect(creemCheckoutPageUrl(CHECKOUT, 'light', undefined)).toBe(`${CHECKOUT}?theme=light`);
  });

  it('keeps parameters the checkout URL already has', () => {
    const url = new URL(creemCheckoutPageUrl(`${CHECKOUT}?discount=X`, 'light', 'en'));
    expect(url.searchParams.get('discount')).toBe('X');
    expect(url.searchParams.get('theme')).toBe('light');
    expect(url.origin + url.pathname).toBe(CHECKOUT);
  });
});
