/**
 * Auto-lock for the Android app: after the app was in the background for the
 * chosen time, a lock screen covers it until the user gives a fingerprint or
 * the master password.
 *
 * This is a screen lock, not a second layer of encryption: the budget stays
 * decrypted in memory while the app process lives.
 */

const DELAY_KEY = 'budgero_auto_lock_v1';
const HIDDEN_AT_KEY = 'budgero_auto_lock_hidden_at';

/** Minutes in the background before the lock, or `off`. 0 = lock at once. */
export type AutoLockDelay = 'off' | 0 | 1 | 5 | 15;
export const AUTO_LOCK_DELAYS: readonly AutoLockDelay[] = ['off', 0, 1, 5, 15];

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* storage is not available: auto-lock stays off */
  }
}

export function getAutoLockDelay(): AutoLockDelay {
  const raw = read(DELAY_KEY);
  if (raw === null) return 'off';
  const minutes = Number(raw);
  return AUTO_LOCK_DELAYS.find((delay) => delay === minutes) ?? 'off';
}

export function setAutoLockDelay(delay: AutoLockDelay): void {
  write(DELAY_KEY, delay === 'off' ? null : String(delay));
  if (delay === 'off') write(HIDDEN_AT_KEY, null);
}

/** The app went to the background. Kept in storage so it survives a restart. */
export function markAppHidden(now = Date.now()): void {
  if (getAutoLockDelay() === 'off') return;
  write(HIDDEN_AT_KEY, String(now));
}

/** The user proved who they are (fingerprint or master password). */
export function markAppUnlocked(): void {
  write(HIDDEN_AT_KEY, null);
}

/** True when the app was in the background for the chosen time or longer. */
export function shouldAutoLock(now = Date.now()): boolean {
  const delay = getAutoLockDelay();
  if (delay === 'off') return false;
  const raw = read(HIDDEN_AT_KEY);
  if (raw === null) return false;
  const hiddenAt = Number(raw);
  if (!Number.isFinite(hiddenAt)) return true;
  const elapsed = now - hiddenAt;
  // A clock that moved backwards must not keep the app open.
  return elapsed < 0 || elapsed >= delay * 60_000;
}
