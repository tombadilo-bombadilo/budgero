import { IS_SELF_HOSTABLE_BUILD } from '@shared/lib/env';

/**
 * The Quackback feedback widget (feedback.budgero.app), cloud only. Self-host
 * loads no third-party script (its CSP allows none) and opens the feedback
 * board in a new tab instead. The widget's floating launcher is hidden
 * (launcher: false): we open it from our own feedback buttons so it has a
 * home on mobile too.
 */

export const QUACKBACK_URL = 'https://feedback.budgero.app';

type QuackbackFn = ((command: string, ...args: unknown[]) => void) & {
  q?: unknown[];
};

declare global {
  interface Window {
    Quackback?: QuackbackFn;
  }
}

/**
 * Defines a queueing stub, so calls made before the SDK has loaded are kept,
 * and loads the SDK. A module call instead of an inline script in index.html,
 * so the CSP needs no 'unsafe-inline'.
 */
export function loadQuackback(): void {
  if (IS_SELF_HOSTABLE_BUILD || typeof window === 'undefined' || window.Quackback) return;
  const stub: QuackbackFn = (...args: unknown[]) => {
    (stub.q = stub.q || []).push(args);
  };
  window.Quackback = stub;
  const script = document.createElement('script');
  script.async = true;
  script.src = `${QUACKBACK_URL}/api/widget/sdk.js`;
  document.head.appendChild(script);
  window.Quackback('init', { launcher: false });
}

/** Open the Quackback feedback panel (self-host: the board, in a new tab). */
export function openQuackback(): void {
  if (IS_SELF_HOSTABLE_BUILD) {
    window.open(QUACKBACK_URL, '_blank', 'noopener,noreferrer');
    return;
  }
  window.Quackback?.('open');
}
