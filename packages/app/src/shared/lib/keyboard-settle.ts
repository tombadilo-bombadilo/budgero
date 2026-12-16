import { NATIVE_IME_CHANGE_EVENT } from '@shared/lib/native/ime-inset';

/** Input types that do not open the on-screen keyboard. */
const NO_KEYBOARD_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/** True when the focused element is a text field (one that opens the on-screen keyboard). */
export function isTextFieldFocused(doc: Document = document): boolean {
  const el = doc.activeElement;
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) return !el.readOnly && !NO_KEYBOARD_INPUTS.has(el.type);
  return el instanceof HTMLElement && el.isContentEditable === true;
}

/** How long the page must stay the same size before it counts as settled. */
const QUIET_MS = 120;
/** Without any resize (no on-screen keyboard), go ahead after this long. */
const NO_RESIZE_MS = 250;
/** Never wait longer than this. */
const MAX_WAIT_MS = 700;

/**
 * Closes the on-screen keyboard and runs `next` once the page has stopped
 * changing size. Opening a dropdown while the keyboard slides away does not
 * work: the page grows under it, and Radix closes a Select on every resize.
 */
export function closeKeyboardThen(next: () => void): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
  const vv = window.visualViewport;
  let done = false;
  let quiet: ReturnType<typeof setTimeout> = setTimeout(finish, NO_RESIZE_MS);
  const cap = setTimeout(finish, MAX_WAIT_MS);

  function onResize() {
    clearTimeout(quiet);
    quiet = setTimeout(finish, QUIET_MS);
  }
  function finish() {
    if (done) return;
    done = true;
    clearTimeout(quiet);
    clearTimeout(cap);
    vv?.removeEventListener('resize', onResize);
    window.removeEventListener('resize', onResize);
    window.removeEventListener(NATIVE_IME_CHANGE_EVENT, onResize);
    next();
  }
  vv?.addEventListener('resize', onResize);
  window.addEventListener('resize', onResize);
  window.addEventListener(NATIVE_IME_CHANGE_EVENT, onResize);
}
