import { afterEach, describe, expect, it, vi } from 'vitest';

import { closeKeyboardThen, isTextFieldFocused } from './keyboard-settle';

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('isTextFieldFocused', () => {
  it('is true for text inputs and text areas only', () => {
    document.body.innerHTML =
      '<input id="t" type="text"><input id="c" type="checkbox"><textarea id="a"></textarea><button id="b"></button><input id="r" readonly>';
    const focus = (id: string) => (document.getElementById(id) as HTMLElement).focus();
    focus('t');
    expect(isTextFieldFocused()).toBe(true);
    focus('a');
    expect(isTextFieldFocused()).toBe(true);
    focus('c');
    expect(isTextFieldFocused()).toBe(false);
    focus('b');
    expect(isTextFieldFocused()).toBe(false);
    focus('r');
    expect(isTextFieldFocused()).toBe(false);
  });
});

describe('closeKeyboardThen', () => {
  it('blurs the field and waits until resizing has stopped', () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<input id="t">';
    const input = document.getElementById('t') as HTMLInputElement;
    input.focus();
    const next = vi.fn();
    closeKeyboardThen(next);
    expect(document.activeElement).not.toBe(input);

    // The keyboard slides away: the page resizes a few times.
    vi.advanceTimersByTime(100);
    window.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(100);
    window.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(100);
    expect(next).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('goes ahead without any resize, and never waits forever', () => {
    vi.useFakeTimers();
    const quiet = vi.fn();
    closeKeyboardThen(quiet);
    vi.advanceTimersByTime(250);
    expect(quiet).toHaveBeenCalledTimes(1);

    const busy = vi.fn();
    closeKeyboardThen(busy);
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(100);
      window.dispatchEvent(new Event('resize'));
    }
    expect(busy).toHaveBeenCalledTimes(1);
  });
});
