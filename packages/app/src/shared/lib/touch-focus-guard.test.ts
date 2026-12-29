import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { allowFieldFocus, opensKeyboard, useTouchFocusGuard } from './touch-focus-guard';

function html(markup: string) {
  document.body.innerHTML = markup;
  return (selector: string) => document.querySelector<HTMLElement>(selector)!;
}

describe('touch focus guard', () => {
  it('knows which fields open the keyboard', () => {
    const $ = html(
      '<input id="t"><input id="c" type="checkbox"><textarea id="a"></textarea><input id="r" readonly><button id="b"></button>'
    );
    expect(opensKeyboard($('#t'))).toBe(true);
    expect(opensKeyboard($('#a'))).toBe(true);
    expect(opensKeyboard($('#c'))).toBe(false);
    expect(opensKeyboard($('#r'))).toBe(false);
    expect(opensKeyboard($('#b'))).toBe(false);
  });

  it('refuses focus nobody tapped for (autoFocus, a panel opening)', () => {
    const $ = html('<div role="dialog"><input id="memo"></div>');
    expect(allowFieldFocus($('#memo'), { tapTarget: null, tapAt: 0, keyAt: 0 }, 5000)).toBe(false);
  });

  it('refuses "next field" focus after a pick in a picker panel', () => {
    const $ = html(
      '<form><input id="memo"></form><div role="dialog"><div id="pick">Food</div></div>'
    );
    const state = { tapTarget: $('#pick'), tapAt: 4900, keyAt: 0 };
    expect(allowFieldFocus($('#memo'), state, 5000)).toBe(false);
  });

  it('allows the field that was tapped, or its label', () => {
    const $ = html(
      '<div role="dialog"><label id="l" for="memo">Memo</label><input id="memo"></div>'
    );
    expect(
      allowFieldFocus($('#memo'), { tapTarget: $('#memo'), tapAt: 4900, keyAt: 0 }, 5000)
    ).toBe(true);
    expect(allowFieldFocus($('#memo'), { tapTarget: $('#l'), tapAt: 4900, keyAt: 0 }, 5000)).toBe(
      true
    );
  });

  it('allows a page button that reveals a search field', () => {
    const $ = html('<button id="search"></button><input id="q">');
    const state = { tapTarget: $('#search'), tapAt: 4900, keyAt: 0 };
    expect(allowFieldFocus($('#q'), state, 5000)).toBe(true);
  });

  it('allows focus moved by a hardware key', () => {
    const $ = html('<div role="dialog"><input id="memo"></div>');
    expect(allowFieldFocus($('#memo'), { tapTarget: null, tapAt: 0, keyAt: 4500 }, 5000)).toBe(
      true
    );
  });

  it('survives a keydown without a key (autofill)', () => {
    const onError = vi.fn((event: ErrorEvent) => event.preventDefault());
    window.addEventListener('error', onError);
    const { unmount } = renderHook(() => useTouchFocusGuard());
    document.body.dispatchEvent(new Event('keydown', { bubbles: true }));
    unmount();
    window.removeEventListener('error', onError);
    expect(onError).not.toHaveBeenCalled();
  });

  it('hides a refused focus from the field, so it cannot take the focus back', () => {
    const $ = html('<div role="dialog" tabindex="-1"><input id="date"></div>');
    vi.stubGlobal('innerWidth', 476);
    const onFocus = vi.fn();
    document.body.addEventListener('focusin', onFocus);
    const { unmount } = renderHook(() => useTouchFocusGuard());
    $('#date').focus();
    expect(document.activeElement).toBe($('[role=dialog]'));
    expect(onFocus.mock.calls.map(([event]) => event.target)).not.toContain($('#date'));
    unmount();
    document.body.removeEventListener('focusin', onFocus);
    vi.unstubAllGlobals();
  });
});
