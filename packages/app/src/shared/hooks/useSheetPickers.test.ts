import { describe, expect, it } from 'vitest';

import { prefersSheets, prefersTouchFields } from './useSheetPickers';

function win(width: number, screenHeight: number, coarse: boolean) {
  return {
    innerWidth: width,
    screen: { height: screenHeight } as Screen,
    matchMedia: (query: string) =>
      ({ matches: coarse && query === '(pointer: coarse)' }) as MediaQueryList,
  };
}

describe('prefersSheets', () => {
  it('uses sheets on phones', () => {
    expect(prefersSheets(win(412, 915, true))).toBe(true);
    expect(prefersSheets(win(360, 640, true))).toBe(true);
  });

  it('uses sheets on short touch screens in the wide layout (unfolded foldables)', () => {
    expect(prefersSheets(win(841, 900, true))).toBe(true);
  });

  it('keeps popovers on tall tablets and on desktops', () => {
    expect(prefersSheets(win(820, 1180, true))).toBe(false);
    expect(prefersSheets(win(1440, 900, false))).toBe(false);
    expect(prefersSheets(win(800, 600, false))).toBe(false);
  });
});

describe('prefersTouchFields', () => {
  it('covers phones and touch screens of any height, not computers', () => {
    expect(prefersTouchFields(win(476, 752, true))).toBe(true);
    expect(prefersTouchFields(win(850, 1040, true))).toBe(true);
    expect(prefersTouchFields(win(1440, 900, false))).toBe(false);
  });
});
