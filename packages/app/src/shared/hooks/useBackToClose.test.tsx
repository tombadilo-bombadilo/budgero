import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useBackToClose } from './useBackToClose';

describe('useBackToClose', () => {
  it('adds a history entry while open and closes on Back', () => {
    window.history.replaceState({ idx: 3 }, '');
    const close = vi.fn();
    const { rerender } = renderHook(({ open }) => useBackToClose(open, close), {
      initialProps: { open: false },
    });
    const before = window.history.length;
    rerender({ open: true });
    expect(window.history.length).toBe(before + 1);
    // The router's own state is kept.
    expect((window.history.state as { idx: number }).idx).toBe(3);

    // Back: the browser restores the previous state and fires popstate.
    act(() => {
      window.history.replaceState({ idx: 3 }, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('keeps both menu and form open when Back dismisses a nested picker', () => {
    window.history.replaceState({ idx: 2 }, '');
    const menu = vi.fn();
    const form = vi.fn();
    const picker = vi.fn();
    renderHook(() => useBackToClose(true, menu));
    renderHook(() => useBackToClose(true, form));
    const formState = window.history.state;
    renderHook(() => useBackToClose(true, picker));
    act(() => {
      window.history.replaceState(formState, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(picker).toHaveBeenCalledOnce();
    expect(form).not.toHaveBeenCalled();
    expect(menu).not.toHaveBeenCalled();
    window.history.replaceState({ idx: 2 }, '');
  });

  it('removes its entry when closed another way', () => {
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const { rerender } = renderHook(({ open }) => useBackToClose(open, () => {}), {
      initialProps: { open: true },
    });
    rerender({ open: false });
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
  });
});
