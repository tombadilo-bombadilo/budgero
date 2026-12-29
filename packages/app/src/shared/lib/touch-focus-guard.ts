import * as React from 'react';

import { prefersSheets } from '@shared/hooks/useSheetPickers';

/** True for fields that bring up the on-screen keyboard when focused. */
export function opensKeyboard(el: Element | null): el is HTMLElement {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) {
    if (el.readOnly) return false;
    return ![
      'button',
      'checkbox',
      'radio',
      'range',
      'submit',
      'reset',
      'color',
      'file',
      'hidden',
    ].includes(el.type);
  }
  return (el as HTMLElement).isContentEditable === true;
}

/** A tap this recent counts as the cause of the focus that follows it. */
const TAP_WINDOW_MS = 800;
/** A hardware key this recent (Tab, Enter, arrows) lets focus move on its own. */
const KEY_WINDOW_MS = 1000;
const PANEL_SELECTOR = '[role="dialog"], [role="alertdialog"]';

interface GuardState {
  tapTarget: Element | null;
  tapAt: number;
  keyAt: number;
}

/** The field this tap was aimed at: the field itself, its label, or a wrapper around it. */
function tapAimsAt(tap: Element, field: HTMLElement): boolean {
  if (tap === field || field.contains(tap) || tap.contains(field)) return true;
  const label = tap.closest('label');
  return !!label && label.control === field;
}

/**
 * Decides whether a text field may take focus on a touch phone. The keyboard
 * only opens when the person taps a text field: focus that code moves into a
 * field (autoFocus, "next field" after a pick, a panel opening) is refused.
 * Exported for tests.
 */
export function allowFieldFocus(field: HTMLElement, state: GuardState, now: number): boolean {
  if (now - state.keyAt < KEY_WINDOW_MS) return true;
  const tap = state.tapTarget;
  if (!tap || now - state.tapAt > TAP_WINDOW_MS) return false;
  if (tapAimsAt(tap, field)) return true;
  // A page button that reveals a field (a search toggle) may focus it, but
  // nothing inside a panel or picker may push the keyboard open.
  return !tap.closest(PANEL_SELECTOR) && !field.closest(PANEL_SELECTOR);
}

/**
 * On phones and short touch screens, stops the on-screen keyboard from
 * opening unless a text field was tapped. Mounted once near the app root.
 */
export function useTouchFocusGuard(): void {
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const state: GuardState = { tapTarget: null, tapAt: 0, keyAt: 0 };

    const onPointerDown = (event: PointerEvent) => {
      state.tapTarget = event.target instanceof Element ? event.target : null;
      state.tapAt = Date.now();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Keys typed on the on-screen keyboard come from a field that is already focused.
      if (opensKeyboard(document.activeElement)) return;
      // Autofill and some keyboards send keydown events without a key.
      const key = event.key ?? '';
      if (key === 'Tab' || key === 'Enter' || key.startsWith('Arrow')) {
        state.keyAt = Date.now();
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      const field = event.target;
      if (!(field instanceof HTMLElement) || !opensKeyboard(field)) return;
      if (!prefersSheets(window)) return;
      if (allowFieldFocus(field, state, Date.now())) return;
      // The field must not see this focus: one that selects its text on focus
      // (select() focuses the field in Chrome) would take it straight back.
      event.stopImmediatePropagation();
      const panel = field.closest<HTMLElement>(PANEL_SELECTOR);
      field.blur();
      panel?.focus({ preventScroll: true });
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, []);
}
