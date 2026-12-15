import { afterEach, describe, expect, it } from 'vitest';
import {
  dateStringInTimeZone,
  getTodayDateString,
  getTodayTimeZone,
  setClock,
  setTodayTimeZone,
} from '../src';
import { getLocalDateString } from '../src/utils/date';

// 2026-12-15 20:00 UTC: already the 16th in Auckland (UTC+13), still the 15th in Los Angeles (UTC-8).
const AT = Date.UTC(2026, 11, 15, 20);

afterEach(() => {
  setClock(null);
  setTodayTimeZone(null);
});

describe('today in a chosen time zone', () => {
  it('reads the calendar day of an instant in a zone', () => {
    expect(dateStringInTimeZone(new Date(AT), 'Pacific/Auckland')).toBe('2026-12-16');
    expect(dateStringInTimeZone(new Date(AT), 'America/Los_Angeles')).toBe('2026-12-15');
  });

  it('moves today with the zone, on the same clock', () => {
    setClock(AT);
    setTodayTimeZone('Pacific/Auckland');
    expect(getTodayDateString()).toBe('2026-12-16');
    expect(getLocalDateString()).toBe('2026-12-16');
    setTodayTimeZone('America/Los_Angeles');
    expect(getTodayDateString()).toBe('2026-12-15');
    expect(getLocalDateString()).toBe('2026-12-15');
  });

  it('never shifts a date that is passed in', () => {
    setTodayTimeZone('Pacific/Auckland');
    expect(getLocalDateString(new Date(2026, 0, 31))).toBe('2026-01-31');
  });

  it('ignores an unknown zone and falls back to the device', () => {
    setTodayTimeZone('Mars/Olympus_Mons');
    expect(getTodayTimeZone()).toBeNull();
    setClock(AT);
    const d = new Date(AT);
    expect(getTodayDateString()).toBe(getLocalDateString(d));
  });
});
