import * as React from 'react';

import { getNativeImeInset, onNativeImeInsetChange } from '@shared/lib/native/ime-inset';

/**
 * Keeps CSS variables on <html> in step with the visible part of the page
 * (the visual viewport), which shrinks when the on-screen keyboard opens:
 *
 * - `--vv-height`: visible height in CSS px;
 * - `--vv-top`: how far the visible part is scrolled down the page;
 * - `--vv-safe-bottom`: the bottom safe-area inset, or 0 while the keyboard
 *   covers it.
 *
 * Mobile Chrome only shrinks the visual viewport (`dvh` stays tall), the
 * Android app's WebView shrinks the whole page; both show up here. Sheets size
 * themselves from these variables so they sit above the keyboard. Several
 * users share one listener.
 */
let users = 0;
let stop: (() => void) | null = null;

/** The keyboard is open when the visible height drops below this share of the tallest seen. */
const KEYBOARD_SHARE = 0.8;
/** Tallest visible height seen in the current orientation (kept between sheets). */
let tallest = 0;
let orientation: boolean | null = null;

function start(): () => void {
  const root = document.documentElement;
  const vv = window.visualViewport;
  let frame = 0;
  let lastHeight: number | null = null;
  let lastTop: number | null = null;
  let lastSafeBottom: string | null = null;
  let lastKeyboardOpen: boolean | null = null;

  const apply = () => {
    frame = 0;
    const rawHeight = vv ? vv.height : window.innerHeight;
    const nativeIme = getNativeImeInset();
    const height = Math.max(0, rawHeight - nativeIme);
    const top = vv ? vv.offsetTop : 0;
    const landscape = window.screen.width > window.screen.height;
    if (landscape !== orientation) {
      orientation = landscape;
      tallest = 0;
    }
    tallest = Math.max(tallest, rawHeight);
    const keyboardOpen = nativeIme > 0 || height < tallest * KEYBOARD_SHARE;
    const safeBottom =
      nativeIme > 0
        ? `max(0px, calc(env(safe-area-inset-bottom, 0px) - ${nativeIme}px))`
        : keyboardOpen
          ? '0px'
          : 'env(safe-area-inset-bottom, 0px)';
    if (height !== lastHeight) {
      lastHeight = height;
      root.style.setProperty('--vv-height', `${height}px`);
    }
    if (top !== lastTop) {
      lastTop = top;
      root.style.setProperty('--vv-top', `${top}px`);
    }
    if (safeBottom !== lastSafeBottom) {
      lastSafeBottom = safeBottom;
      root.style.setProperty('--vv-safe-bottom', safeBottom);
    }
    if (keyboardOpen !== lastKeyboardOpen) {
      lastKeyboardOpen = keyboardOpen;
      root.toggleAttribute('data-keyboard-open', keyboardOpen);
    }
  };
  // Resize must apply before the next paint so sheets track the WebView/keyboard
  // in the same frame instead of lagging behind by a frame.
  const applyNow = () => {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    apply();
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };

  apply();
  vv?.addEventListener('resize', applyNow);
  vv?.addEventListener('scroll', schedule);
  window.addEventListener('resize', applyNow);
  const stopNativeIme = onNativeImeInsetChange(applyNow);
  return () => {
    if (frame) cancelAnimationFrame(frame);
    vv?.removeEventListener('resize', applyNow);
    vv?.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', applyNow);
    stopNativeIme();
    for (const name of ['--vv-height', '--vv-top', '--vv-safe-bottom']) {
      root.style.removeProperty(name);
    }
    root.removeAttribute('data-keyboard-open');
  };
}

export function useVisualViewportVars(active = true): void {
  React.useLayoutEffect(() => {
    if (!active || typeof window === 'undefined') return;
    users += 1;
    if (users === 1) stop = start();
    return () => {
      users -= 1;
      if (users === 0) {
        stop?.();
        stop = null;
      }
    };
  }, [active]);
}
