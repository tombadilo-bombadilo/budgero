/**
 * Android app: reminders that the phone shows by itself, also when the app is
 * closed. The web app can only notify while a tab is open; here every known
 * future reminder is handed to Android ahead of time.
 *
 * A small ledger in localStorage records what was handed over, so a later run
 * only schedules what is new, cancels what is no longer wanted, and knows
 * which reminders Android has already shown.
 */
import { nativeNotifications, type NativeNotification } from './capacitor';

const LEDGER_KEY = 'budgero_native_reminders_v1';
/** Reminders show at this hour (phone time) on their day. */
export const REMINDER_HOUR = 9;
const MAX_ANDROID_ID = 2147483647;

export interface PlannedReminder {
  id: number;
  budgetId: number;
  /** Local date (YYYY-MM-DD) on which the reminder shows. */
  notifyDate: string;
  title: string;
  body: string;
}

interface LedgerEntry {
  budgetId: number;
  /** Epoch ms at which Android shows it. */
  at: number;
  /** Text fingerprint, to re-schedule when the name or amount changes. */
  text: string;
}

type Ledger = Record<string, LedgerEntry>;

function readLedger(): Ledger {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(LEDGER_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Ledger) : {};
  } catch {
    return {};
  }
}

function writeLedger(ledger: Ledger): void {
  try {
    localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger));
  } catch {
    /* no-op */
  }
}

export function reminderTime(notifyDate: string): number {
  const [year, month, day] = notifyDate.slice(0, 10).split('-').map(Number);
  return new Date(year, month - 1, day, REMINDER_HOUR, 0, 0, 0).getTime();
}

export interface ReminderPlan {
  schedule: NativeNotification[];
  cancel: number[];
  ledger: Ledger;
}

/** Pure: what to schedule and cancel so Android matches `wanted`. */
export function planReminders(
  ledger: Ledger,
  wanted: PlannedReminder[],
  budgetId: number,
  now: number
): ReminderPlan {
  const next: Ledger = { ...ledger };
  const schedule: NativeNotification[] = [];
  const cancel: number[] = [];
  const keep = new Set<string>();

  for (const reminder of wanted) {
    if (reminder.id <= 0 || reminder.id > MAX_ANDROID_ID) continue;
    const at = reminderTime(reminder.notifyDate);
    // Too close or in the past: the in-app check shows it right away.
    if (!Number.isFinite(at) || at <= now + 60_000) continue;
    const key = String(reminder.id);
    const text = `${reminder.title}\n${reminder.body}`;
    keep.add(key);
    const existing = ledger[key];
    if (existing && existing.at === at && existing.text === text) continue;
    schedule.push({
      id: reminder.id,
      title: reminder.title,
      body: reminder.body,
      schedule: { at: new Date(at).toISOString(), allowWhileIdle: true },
    });
    next[key] = { budgetId: reminder.budgetId, at, text };
  }

  for (const [key, entry] of Object.entries(ledger)) {
    if (entry.budgetId !== budgetId || keep.has(key)) continue;
    // Shown already: keep the record until the occurrence is marked notified.
    if (entry.at <= now) continue;
    cancel.push(Number(key));
    delete next[key];
  }

  return { schedule, cancel, ledger: next };
}

/** Makes Android's scheduled reminders for this budget match `wanted`. */
export async function syncNativeReminders(
  wanted: PlannedReminder[],
  budgetId: number
): Promise<void> {
  const native = nativeNotifications();
  if (!native) return;
  const plan = planReminders(readLedger(), wanted, budgetId, Date.now());
  if (plan.cancel.length) {
    await native.cancel({ notifications: plan.cancel.map((id) => ({ id })) });
  }
  if (plan.schedule.length) {
    await native.schedule({ notifications: plan.schedule });
  }
  writeLedger(plan.ledger);
}

/**
 * State of one reminder: 'shown' = Android showed it while the app was
 * closed, 'pending' = Android will show it later, 'none' = not handed over.
 */
export function nativeReminderState(id: number): 'shown' | 'pending' | 'none' {
  const entry = readLedger()[String(id)];
  if (!entry) return 'none';
  return entry.at <= Date.now() ? 'shown' : 'pending';
}

export function forgetNativeReminder(id: number): void {
  const ledger = readLedger();
  if (!(String(id) in ledger)) return;
  delete ledger[String(id)];
  writeLedger(ledger);
}

/** Sign-out / reset: nothing of this account may show later. */
export async function cancelAllNativeReminders(): Promise<void> {
  const native = nativeNotifications();
  if (!native) return;
  const ids = Object.keys(readLedger()).map(Number);
  try {
    if (ids.length) await native.cancel({ notifications: ids.map((id) => ({ id })) });
  } catch {
    /* no-op */
  }
  try {
    localStorage.removeItem(LEDGER_KEY);
  } catch {
    /* no-op */
  }
}
