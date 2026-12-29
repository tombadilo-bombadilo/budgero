import * as React from 'react';

/** Narrower than this is the phone layout (the same breakpoint as useIsMobile). */
const PHONE_WIDTH = 768;

/**
 * Touch screens shorter than this (CSS px, current orientation) also get
 * sheets: unfolded foldables and small tablets in landscape lose most of their
 * height to the on-screen keyboard, the same as a phone.
 */
export const SHORT_TOUCH_SCREEN = 1000;

type SheetWindow = Pick<Window, 'innerWidth' | 'matchMedia' | 'screen'>;

/**
 * Pickers and popovers open as bottom sheets on phones and on short touch
 * screens. Uses the screen size, not the page size, so the answer does not
 * flip while the on-screen keyboard shrinks the page.
 */
export function prefersSheets(win: SheetWindow): boolean {
  if (win.innerWidth < PHONE_WIDTH) return true;
  const touch = win.matchMedia('(pointer: coarse)').matches;
  return touch && win.screen.height < SHORT_TOUCH_SCREEN;
}

/** Phones, plus every device used mainly by touch, whatever its size (unfolded foldables, tablets). */
export function prefersTouchFields(win: SheetWindow): boolean {
  return prefersSheets(win) || win.matchMedia('(pointer: coarse)').matches;
}

function subscribe(onChange: () => void) {
  window.addEventListener('resize', onChange);
  window.addEventListener('orientationchange', onChange);
  const pointer = window.matchMedia('(pointer: coarse)');
  pointer.addEventListener?.('change', onChange);
  return () => {
    window.removeEventListener('resize', onChange);
    window.removeEventListener('orientationchange', onChange);
    pointer.removeEventListener?.('change', onChange);
  };
}

const snapshot = () => prefersSheets(window);
const touchFieldsSnapshot = () => prefersTouchFields(window);
const serverSnapshot = () => false;

export function useSheetPickers(): boolean {
  return React.useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}

/** True where a field should be a button that opens a picker, so no on-screen keyboard appears. */
export function useTouchFields(): boolean {
  return React.useSyncExternalStore(subscribe, touchFieldsSnapshot, serverSnapshot);
}
