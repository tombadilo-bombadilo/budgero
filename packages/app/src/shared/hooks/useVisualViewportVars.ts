import * as React from 'react';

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

  const apply = () => {
    frame = 0;
    const height = vv ? vv.height : window.innerHeight;
    const top = vv ? vv.offsetTop : 0;
    const landscape = window.screen.width > window.screen.height;
    if (landscape !== orientation) {
      orientation = landscape;
      tallest = 0;
    }
    tallest = Math.max(tallest, height);
    const keyboardOpen = height < tallest * KEYBOARD_SHARE;
    root.style.setProperty('--vv-height', `${height}px`);
    root.style.setProperty('--vv-top', `${top}px`);
    root.style.setProperty(
      '--vv-safe-bottom',
      keyboardOpen ? '0px' : 'env(safe-area-inset-bottom, 0px)'
    );
    root.toggleAttribute('data-keyboard-open', keyboardOpen);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };

  apply();
  vv?.addEventListener('resize', schedule);
  vv?.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  return () => {
    if (frame) cancelAnimationFrame(frame);
    vv?.removeEventListener('resize', schedule);
    vv?.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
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
