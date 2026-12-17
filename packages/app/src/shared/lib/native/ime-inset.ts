import { opensKeyboard } from '@shared/lib/touch-focus-guard';

/** Dispatched on window whenever the Android shell reports a keyboard height change. */
export const NATIVE_IME_CHANGE_EVENT = 'budgero-ime-change';

type Listener = (height: number) => void;

const listeners = new Set<Listener>();
let currentInset = 0;

declare global {
  interface Window {
    __budgeroSetImeInset?: (heightPx: number) => void;
  }
}

function readInitialInset(): number {
  if (typeof document === 'undefined') return 0;
  const raw = document.documentElement.style.getPropertyValue('--native-ime-height');
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
}

function keepPageFieldVisible(imeHeight: number): void {
  if (imeHeight <= 0 || typeof document === 'undefined' || typeof window === 'undefined') return;
  const active = document.activeElement;
  if (!opensKeyboard(active) || !(active instanceof HTMLElement)) return;
  // Sheets keep their own focused field visible via followFocusedField.
  if (active.closest('[data-sheet-body]')) return;
  const scroller = document.getElementById('root');
  if (!scroller || !scroller.contains(active)) return;
  const visibleBottom = window.innerHeight - imeHeight - 16;
  const rect = active.getBoundingClientRect();
  if (rect.bottom > visibleBottom) {
    scroller.scrollTop += rect.bottom - visibleBottom;
  }
}

/**
 * Called by the Android shell (MainActivity) when `windowSoftInputMode="adjustNothing"`
 * keeps the WebView from resizing and avoids WebView GPU black-frame flashes.
 */
export function setNativeImeInset(heightPx: number): void {
  const next = Number.isFinite(heightPx) && heightPx > 0 ? Math.round(heightPx) : 0;
  const prev = currentInset;
  if (next === prev) return;
  currentInset = next;
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--native-ime-height', `${next}px`);
  }
  for (const listener of listeners) listener(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(NATIVE_IME_CHANGE_EVENT));
  }
  if (next > prev) keepPageFieldVisible(next);
}

/** Current Android IME overlap in CSS px (0 on the web or when the keyboard is closed). */
export function getNativeImeInset(): number {
  return currentInset;
}

/** Subscribe to Android IME height changes. Returns an unsubscribe function. */
export function onNativeImeInsetChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (typeof window !== 'undefined') {
  currentInset = readInitialInset();
  window.__budgeroSetImeInset = setNativeImeInset;
}
