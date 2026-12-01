import { nativeHaptics } from '@shared/lib/native/capacitor';

export type HapticKind =
  /** A tap on a key or a small control. */
  | 'light'
  /** A gesture that took effect: a swipe passed its threshold, a long press. */
  | 'medium'
  /** A value moved one step: a switch, a segmented control. */
  | 'selection'
  | 'success'
  | 'error';

const WEB_PATTERNS: Record<HapticKind, number | number[]> = {
  light: 10,
  medium: 15,
  selection: 8,
  success: 12,
  error: [20, 60, 20],
};

/**
 * Short vibration for touch feedback. In the Android app it uses the native
 * haptics engine; in a mobile browser it falls back to `navigator.vibrate`.
 * Does nothing where neither exists (desktop, iOS Safari).
 */
export function haptic(kind: HapticKind = 'light'): void {
  if (typeof window === 'undefined') return;
  const native = nativeHaptics();
  if (native) {
    const call =
      kind === 'success'
        ? native.notification({ type: 'SUCCESS' })
        : kind === 'error'
          ? native.notification({ type: 'ERROR' })
          : kind === 'selection'
            ? native.selectionStart().then(() => native.selectionChanged())
            : native.impact({ style: kind === 'medium' ? 'MEDIUM' : 'LIGHT' });
    void call.catch(() => {});
    return;
  }
  if (!('navigator' in window) || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(WEB_PATTERNS[kind]);
  } catch {
    /* ignore */
  }
}
