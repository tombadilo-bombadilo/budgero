import { useEffect, useSyncExternalStore } from 'react';
import { create } from 'zustand';

/**
 * Bottom panels (selection toolbars, edit bars, walkthrough cards) register
 * here while they are on screen, so floating buttons such as the chat bubble
 * step aside and never cover their actions.
 */
interface FloatingPanelState {
  open: number;
  add: () => void;
  remove: () => void;
}

export const useFloatingPanelStore = create<FloatingPanelState>((set) => ({
  open: 0,
  add: () => set((state) => ({ open: state.open + 1 })),
  remove: () => set((state) => ({ open: Math.max(0, state.open - 1) })),
}));

/** Marks a bottom panel as on screen while `active` is true. */
export function useFloatingPanel(active = true): void {
  const add = useFloatingPanelStore((s) => s.add);
  const remove = useFloatingPanelStore((s) => s.remove);
  useEffect(() => {
    if (!active) return;
    add();
    return remove;
  }, [active, add, remove]);
}

/**
 * Radix dialogs, sheets, drawers and menus lock page scroll while open and
 * mark the body with `data-scroll-locked`.
 */
function modalOpen(): boolean {
  return typeof document !== 'undefined' && document.body.hasAttribute('data-scroll-locked');
}

function subscribeToModal(onChange: () => void): () => void {
  if (typeof MutationObserver === 'undefined') return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ['data-scroll-locked'],
  });
  return () => observer.disconnect();
}

export function useModalOpen(): boolean {
  return useSyncExternalStore(subscribeToModal, modalOpen, () => false);
}

/** True while a bottom panel, dialog, sheet or menu is open. */
export function useFloatingButtonsCovered(): boolean {
  const panels = useFloatingPanelStore((s) => s.open > 0);
  const modal = useModalOpen();
  return panels || modal;
}
