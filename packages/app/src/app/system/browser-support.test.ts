import { describe, expect, it } from 'vitest';
import { isBrowserSupported } from './browser-support';

const browser = (parts: object) => parts as unknown as typeof globalThis;
const layers = { CSSLayerBlockRule: class {} };

describe('isBrowserSupported', () => {
  it('accepts a current browser', () => {
    expect(isBrowserSupported(browser({ ...layers, Array, Object }))).toBe(true);
  });

  it('refuses one without cascade layers, Array.at or Object.hasOwn', () => {
    expect(isBrowserSupported(browser({ Array, Object }))).toBe(false);
    expect(isBrowserSupported(browser({ ...layers, Array: { prototype: {} }, Object }))).toBe(
      false
    );
    expect(isBrowserSupported(browser({ ...layers, Array, Object: {} }))).toBe(false);
  });
});
