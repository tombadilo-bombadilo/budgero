import * as React from 'react';

const STATE_KEY = '__budgeroSheet';
let nextId = 1;

/**
 * Lets the phone's Back button (or back gesture) close an open sheet instead
 * of leaving the page: opening adds a history entry with the same URL, Back
 * removes it and closes the sheet. Closing the sheet any other way removes the
 * entry again. The entry keeps the router's own state, so the router sees no
 * navigation.
 */
export function useBackToClose(open: boolean, close: () => void): void {
  const closeRef = React.useRef(close);
  React.useEffect(() => {
    closeRef.current = close;
  });

  React.useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const id = nextId++;
    const current: unknown = window.history.state;
    const base = current && typeof current === 'object' ? current : {};
    window.history.pushState({ ...base, [STATE_KEY]: id }, '');

    const isOurs = () => {
      const state: unknown = window.history.state;
      return (
        !!state && typeof state === 'object' && (state as Record<string, unknown>)[STATE_KEY] === id
      );
    };
    let poppedByBack = false;
    const onPop = () => {
      if (isOurs()) return;
      poppedByBack = true;
      closeRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      // Closed by a tap or a pick: drop the entry we added, if it is still on top.
      if (!poppedByBack && isOurs()) window.history.back();
    };
  }, [open]);
}
