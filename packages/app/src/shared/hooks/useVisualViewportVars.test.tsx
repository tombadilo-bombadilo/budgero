import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setNativeImeInset } from '@shared/lib/native/ime-inset';
import { useVisualViewportVars } from './useVisualViewportVars';

function Host({ active = true }: { active?: boolean }) {
  useVisualViewportVars(active);
  return null;
}

describe('useVisualViewportVars', () => {
  const originalVisualViewport = window.visualViewport;

  afterEach(() => {
    setNativeImeInset(0);
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: originalVisualViewport,
    });
    vi.restoreAllMocks();
  });

  it('updates viewport CSS variables synchronously on visualViewport resize', () => {
    const listeners = new Map<string, Set<EventListener>>();
    const mockVv = {
      height: 800,
      offsetTop: 0,
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      },
    };
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: mockVv,
    });

    // Ensure rAF is never required for resize updates.
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

    const { unmount } = render(<Host />);
    expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px');
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);

    mockVv.height = 460;
    for (const fn of listeners.get('resize') ?? []) fn(new Event('resize'));

    // Applied immediately in the resize event, without waiting for rAF.
    expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('460px');
    expect(document.documentElement.style.getPropertyValue('--vv-safe-bottom')).toBe('0px');
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(true);
    expect(raf).not.toHaveBeenCalled();

    unmount();
    expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('');
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);
  });

  it('subtracts native Android IME insets without resizing visualViewport', () => {
    const mockVv = {
      height: 800,
      offsetTop: 0,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: mockVv,
    });

    const { unmount } = render(<Host />);
    expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px');

    window.__budgeroSetImeInset?.(320);
    expect(document.documentElement.style.getPropertyValue('--native-ime-height')).toBe('320px');
    expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('480px');
    expect(document.documentElement.style.getPropertyValue('--vv-safe-bottom')).toBe(
      'max(0px, calc(env(safe-area-inset-bottom, 0px) - 320px))'
    );
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(true);

    window.__budgeroSetImeInset?.(0);
    expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe('800px');
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);

    unmount();
  });
});
