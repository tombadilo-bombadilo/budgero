import { clock } from './clock.js';
import { ValidationError } from '../types/index.js';

/** IANA zone that decides what "today" is; null = the device's zone. */
let todayTimeZone: string | null = null;

function isKnownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Pick the time zone "today" is read in (the user's setting), or null for the
 * device's own. Only "today" moves: dates passed in are never shifted. An
 * unknown zone falls back to the device's.
 */
export function setTodayTimeZone(zone: string | null): void {
  todayTimeZone = zone && isKnownTimeZone(zone) ? zone : null;
}

export function getTodayTimeZone(): string | null {
  return todayTimeZone;
}

/** Calendar day (YYYY-MM-DD) of the instant `now` in `zone`. */
export function dateStringInTimeZone(now: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}`;
}

/** Today's date (YYYY-MM-DD) in the chosen time zone, or the device's. */
export function getTodayDateString(now: Date = clock.date()): string {
  if (todayTimeZone) return dateStringInTimeZone(now, todayTimeZone);
  return getLocalDateString(now);
}

/**
 * Converts a Date to a YYYY-MM-DD string using local time (no timezone drift).
 * Without a date it returns today, read in the chosen time zone
 * ({@link getTodayDateString}).
 */
export function getLocalDateString(date?: Date): string {
  if (!date) return getTodayDateString();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Converts a Date to a YYYY-MM-DD string using UTC getters.
 *
 * Use for dates that were parsed with a UTC anchor (e.g. `new Date(`${s}T00:00:00Z`)`)
 * so the parse→serialize round trip is symmetric. Serializing a UTC-anchored date
 * with {@link getLocalDateString} shifts it back one day for users west of UTC.
 */
/**
 * Parse a date string for LOCAL calendar reads (getMonth/getFullYear,
 * getLocalDateString, toLocaleDateString).
 *
 * Bare `YYYY-MM-DD` strings are anchored to local midnight — `new Date(str)`
 * would anchor them to UTC midnight, shifting the day/month back for users
 * west of UTC. Anything else (full ISO timestamps, other formats) falls
 * through to `new Date(str)`, which is correct for instants.
 *
 * @returns The parsed Date, or null when unparseable.
 */
export function parseDateOnlyLocal(value: string): Date | null {
  if (!value) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function getUTCDateString(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * True for a real calendar date written as `YYYY-MM-DD`. A time part after it
 * (`2026-10-03T08:30:00`) is accepted: some stored rows carry one and every
 * reader takes the first ten characters.
 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      value
    );
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/**
 * Guard for every write of a transaction date. A row with an empty or malformed
 * date drops out of the registers and the date-based totals but still counts in
 * the account balance, so it must never reach the table.
 */
export function assertTransactionDate(value: unknown): asserts value is string {
  if (!isCalendarDate(value)) {
    throw new ValidationError(
      `Transaction date must be a calendar date (YYYY-MM-DD), got ${JSON.stringify(value) ?? String(value)}.`,
      'date'
    );
  }
}
