import * as React from 'react';

const STATE_KEY = '__budgeroSheet';
let nextId = 1;

function sheetStack(): number[] {
  const stack: unknown = window.history.state?.[STATE_KEY];
  return Array.isArray(stack) ? stack : [];
}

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
    // Keep the whole stack: returning from a picker to its form must also
    // leave the menu that owns the form mounted.
    window.history.pushState({ ...base, [STATE_KEY]: [...sheetStack(), id] }, '');

    let poppedByBack = false;
    const onPop = () => {
      if (sheetStack().includes(id)) return;
      poppedByBack = true;
      closeRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      // Closed by a tap or a pick: drop the entry we added, if it is still on top.
      if (!poppedByBack && sheetStack().at(-1) === id) window.history.back();
    };
  }, [open]);
}
