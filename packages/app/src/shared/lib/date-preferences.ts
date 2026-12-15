/**
 * The user's date format and time zone (Settings → Appearance).
 *
 * Both are personal preferences like the language: localStorage is the
 * device cache, read synchronously at load, and the value follows the user
 * through synced state (see app/system/personal-preferences.ts).
 *
 * - Date format decides how numeric dates show (15/12/2026, 12/15/2026, …),
 *   the order typed dates are read in, and day-first or month-first order in
 *   written dates. "auto" keeps each screen's language-based format.
 * - Time zone decides what "today" is. "auto" is the device's zone. Stored
 *   dates are calendar days (YYYY-MM-DD) and never move.
 */
import { useSyncExternalStore } from 'react';

export const DATE_FORMATS = [
  'auto',
  'dd/MM/yyyy',
  'MM/dd/yyyy',
  'yyyy-MM-dd',
  'dd.MM.yyyy',
] as const;
export type DateFormatPreference = (typeof DATE_FORMATS)[number];
export type ExplicitDateFormat = Exclude<DateFormatPreference, 'auto'>;

/** 'auto' or an IANA zone name such as 'Pacific/Auckland'. */
export type TimeZonePreference = string;
export const AUTO_TIME_ZONE = 'auto';

/** Synced state keys (user scope). */
export const DATE_FORMAT_PREFERENCE_KEY = 'dateFormat';
export const TIME_ZONE_PREFERENCE_KEY = 'timeZone';

const DATE_FORMAT_STORAGE_KEY = 'budgero_date_format_v1';
const TIME_ZONE_STORAGE_KEY = 'budgero_time_zone_v1';

export type DateFieldOrder = 'dmy' | 'mdy' | 'ymd';

const ORDER_OF_FORMAT: Record<ExplicitDateFormat, DateFieldOrder> = {
  'dd/MM/yyyy': 'dmy',
  'MM/dd/yyyy': 'mdy',
  'yyyy-MM-dd': 'ymd',
  'dd.MM.yyyy': 'dmy',
};

export function isDateFormatPreference(value: unknown): value is DateFormatPreference {
  return typeof value === 'string' && (DATE_FORMATS as readonly string[]).includes(value);
}

export function isKnownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function isTimeZonePreference(value: unknown): value is TimeZonePreference {
  return typeof value === 'string' && (value === AUTO_TIME_ZONE || isKnownTimeZone(value));
}

/** The device's own zone. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Every IANA zone the browser knows, for the picker. */
export function supportedTimeZones(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  try {
    const zones = intl.supportedValuesOf?.('timeZone') ?? [];
    if (zones.length) {
      const device = deviceTimeZone();
      return zones.includes(device) ? zones : [...zones, device].sort();
    }
  } catch {
    /* old browser: fall through */
  }
  return [deviceTimeZone(), 'UTC'];
}

function readStored<T>(key: string, isValid: (value: unknown) => value is T): T | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const value = localStorage.getItem(key);
    return isValid(value) ? value : null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage blocked: the setting lasts until reload */
  }
}

export interface DatePreferences {
  dateFormat: DateFormatPreference;
  timeZone: TimeZonePreference;
}

let state: DatePreferences = {
  dateFormat: readStored(DATE_FORMAT_STORAGE_KEY, isDateFormatPreference) ?? 'auto',
  timeZone: readStored(TIME_ZONE_STORAGE_KEY, isTimeZonePreference) ?? AUTO_TIME_ZONE,
};
const listeners = new Set<() => void>();

function update(next: Partial<DatePreferences>): void {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

export function getDatePreferences(): DatePreferences {
  return state;
}

/** True when the user stored a value on this device (not the default). */
export function hasStoredDateFormat(): boolean {
  return readStored(DATE_FORMAT_STORAGE_KEY, isDateFormatPreference) !== null;
}

export function hasStoredTimeZone(): boolean {
  return readStored(TIME_ZONE_STORAGE_KEY, isTimeZonePreference) !== null;
}

export function setDateFormatPreference(value: DateFormatPreference): void {
  if (!isDateFormatPreference(value)) return;
  writeStored(DATE_FORMAT_STORAGE_KEY, value);
  update({ dateFormat: value });
}

export function setTimeZonePreference(value: TimeZonePreference): void {
  if (!isTimeZonePreference(value)) return;
  writeStored(TIME_ZONE_STORAGE_KEY, value);
  update({ timeZone: value });
}

export function subscribeDatePreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Re-renders when the date format or time zone changes. */
export function useDatePreferences(): DatePreferences {
  return useSyncExternalStore(subscribeDatePreferences, getDatePreferences, getDatePreferences);
}

/** The field order of the chosen format, or null when it follows the language. */
export function chosenDateFieldOrder(): DateFieldOrder | null {
  const { dateFormat } = state;
  return dateFormat === 'auto' ? null : ORDER_OF_FORMAT[dateFormat];
}

/** The chosen zone, or null when "today" follows the device. */
export function chosenTimeZone(): string | null {
  return state.timeZone === AUTO_TIME_ZONE ? null : state.timeZone;
}

/** Calendar day (YYYY-MM-DD) of the instant `now` in `zone`. */
export function dateKeyInTimeZone(now: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}`;
}

/**
 * Today's date key (YYYY-MM-DD) in the chosen time zone, or the device's.
 * Core services read the same zone (see shared/runtime/today-time-zone.ts).
 */
export function todayKey(now: Date = new Date()): string {
  const zone = chosenTimeZone();
  if (zone) return dateKeyInTimeZone(now, zone);
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * Today as a Date at local midday on the chosen zone's calendar day, for
 * date maths and pickers (midday: a daylight-saving change never moves it).
 */
export function today(now: Date = new Date()): Date {
  const [year, month, day] = todayKey(now).split('-').map(Number);
  return new Date(year, month - 1, day, 12);
}
