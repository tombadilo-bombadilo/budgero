import { beforeEach, describe, expect, it } from 'vitest';
import {
  getAutoLockDelay,
  markAppHidden,
  markAppUnlocked,
  setAutoLockDelay,
  shouldAutoLock,
} from './auto-lock';

const MINUTE = 60_000;

describe('auto-lock', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('is off by default and never locks', () => {
    expect(getAutoLockDelay()).toBe('off');
    markAppHidden(0);
    expect(shouldAutoLock(100 * MINUTE)).toBe(false);
  });

  it('locks only after the chosen time in the background', () => {
    setAutoLockDelay(5);
    expect(getAutoLockDelay()).toBe(5);
    markAppHidden(1_000);
    expect(shouldAutoLock(1_000 + 5 * MINUTE - 1)).toBe(false);
    expect(shouldAutoLock(1_000 + 5 * MINUTE)).toBe(true);
  });

  it('locks at once with a delay of 0', () => {
    setAutoLockDelay(0);
    expect(shouldAutoLock(5)).toBe(false);
    markAppHidden(5);
    expect(shouldAutoLock(5)).toBe(true);
  });

  it('does not lock again after an unlock', () => {
    setAutoLockDelay(0);
    markAppHidden(5);
    markAppUnlocked();
    expect(shouldAutoLock(10)).toBe(false);
  });

  it('locks when the clock moved backwards', () => {
    setAutoLockDelay(15);
    markAppHidden(10 * MINUTE);
    expect(shouldAutoLock(MINUTE)).toBe(true);
  });

  it('ignores unknown stored values and forgets the timestamp when turned off', () => {
    window.localStorage.setItem('budgero_auto_lock_v1', '7');
    expect(getAutoLockDelay()).toBe('off');
    setAutoLockDelay(1);
    markAppHidden(0);
    setAutoLockDelay('off');
    setAutoLockDelay(1);
    expect(shouldAutoLock(10 * MINUTE)).toBe(false);
  });
});
