import { i18n } from '@lingui/core';
import { parseTypedDate, type TypedDateContext } from '@features/transactions/lib/typed-date';
import {
  AUTO_TIME_ZONE,
  chosenDateFieldOrder,
  getDatePreferences,
  hasStoredDateFormat,
  isTimeZonePreference,
  setDateFormatPreference,
  setTimeZonePreference,
  today,
  todayKey,
} from './date-preferences';
import { formatDate, formatDateKey, formatNumericDate, formatPlainDate } from './date-format';
import { getTodayISO, isFutureDate } from './date-utils';

// 2026-12-15 20:00 UTC: the 16th in Auckland, the 15th in Los Angeles.
const AT = new Date(Date.UTC(2026, 11, 15, 20));
const DATE = new Date(2026, 1, 3, 12); // 3 February 2026

beforeEach(() => {
  localStorage.clear();
  setDateFormatPreference('auto');
  setTimeZonePreference(AUTO_TIME_ZONE);
  localStorage.clear();
  i18n.loadAndActivate({ locale: 'en', messages: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('date format', () => {
  it.each([
    ['dd/MM/yyyy', '03/02/2026'],
    ['MM/dd/yyyy', '02/03/2026'],
    ['yyyy-MM-dd', '2026-02-03'],
    ['dd.MM.yyyy', '03.02.2026'],
  ] as const)('%s shows numeric dates as %s', (format, expected) => {
    setDateFormatPreference(format);
    expect(formatNumericDate(DATE)).toBe(expected);
    expect(formatPlainDate(DATE)).toBe(expected);
    expect(formatDateKey('2026-02-03')).toBe(expected);
  });

  it('Automatic keeps what each screen showed before', () => {
    expect(formatNumericDate(DATE)).toBe('02/03/2026'); // the language (en = US order)
    expect(formatPlainDate(DATE)).toBe(DATE.toLocaleDateString());
    expect(formatDateKey('2026-02-03')).toBe('2026-02-03');
    expect(formatDate(DATE, 'MMM d, yyyy')).toBe('Feb 3, 2026');
  });

  it('puts the day first in written English dates for day-first formats', () => {
    setDateFormatPreference('dd/MM/yyyy');
    expect(formatDate(DATE, 'MMM d, yyyy')).toBe('3 Feb 2026');
    expect(formatDate(DATE, 'PPP')).toBe('3 February 2026');
    setDateFormatPreference('MM/dd/yyyy');
    expect(formatDate(DATE, 'MMM d, yyyy')).toBe('Feb 3, 2026');
  });

  it('leaves machine formats and non-date text alone', () => {
    setDateFormatPreference('dd.MM.yyyy');
    expect(formatDate(DATE, 'yyyy-MM-dd')).toBe('2026-02-03');
    expect(formatDateKey('unknown')).toBe('unknown');
  });

  it('reads 01/02/2026 in the chosen order', () => {
    const context = (): TypedDateContext => ({
      today: new Date(2026, 11, 15, 12),
      order: chosenDateFieldOrder() ?? 'mdy',
      keywords: { today: 'Today', yesterday: 'Yesterday', tomorrow: 'Tomorrow' },
    });
    const read = (text: string) => {
      const date = parseTypedDate(text, context());
      return date && [date.getFullYear(), date.getMonth() + 1, date.getDate()];
    };

    setDateFormatPreference('dd/MM/yyyy');
    expect(read('01/02/2026')).toEqual([2026, 2, 1]); // 1 February
    setDateFormatPreference('MM/dd/yyyy');
    expect(read('01/02/2026')).toEqual([2026, 1, 2]); // 2 January
    setDateFormatPreference('dd.MM.yyyy');
    expect(read('01.02.2026')).toEqual([2026, 2, 1]);
    setDateFormatPreference('yyyy-MM-dd');
    expect(read('2026-02-01')).toEqual([2026, 2, 1]);
    setDateFormatPreference('auto');
    expect(chosenDateFieldOrder()).toBeNull();
  });
});

describe('time zone', () => {
  it('moves today across the date line on the same clock', () => {
    setTimeZonePreference('Pacific/Auckland');
    expect(todayKey(AT)).toBe('2026-12-16');
    setTimeZonePreference('America/Los_Angeles');
    expect(todayKey(AT)).toBe('2026-12-15');
  });

  it('drives getTodayISO, today() and isFutureDate', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AT);
    setTimeZonePreference('Pacific/Auckland');
    expect(getTodayISO()).toBe('2026-12-16');
    const day = today();
    expect([day.getFullYear(), day.getMonth() + 1, day.getDate()]).toEqual([2026, 12, 16]);
    expect(isFutureDate('2026-12-16')).toBe(false);

    setTimeZonePreference('America/Los_Angeles');
    expect(getTodayISO()).toBe('2026-12-15');
    expect(isFutureDate('2026-12-16')).toBe(true);
  });

  it('refuses unknown zones', () => {
    expect(isTimeZonePreference('Mars/Olympus_Mons')).toBe(false);
    setTimeZonePreference('Mars/Olympus_Mons');
    expect(getDatePreferences().timeZone).toBe(AUTO_TIME_ZONE);
  });
});

describe('persistence', () => {
  it('caches both settings on the device and reads them back on the next load', async () => {
    expect(hasStoredDateFormat()).toBe(false);
    setDateFormatPreference('dd/MM/yyyy');
    setTimeZonePreference('Pacific/Auckland');
    expect(localStorage.getItem('budgero_date_format_v1')).toBe('dd/MM/yyyy');
    expect(localStorage.getItem('budgero_time_zone_v1')).toBe('Pacific/Auckland');

    vi.resetModules();
    const fresh = await import('./date-preferences');
    expect(fresh.getDatePreferences()).toEqual({
      dateFormat: 'dd/MM/yyyy',
      timeZone: 'Pacific/Auckland',
    });
    expect(fresh.hasStoredDateFormat()).toBe(true);
  });

  it('ignores a corrupt cached value', async () => {
    localStorage.setItem('budgero_date_format_v1', 'dd-mm');
    localStorage.setItem('budgero_time_zone_v1', 'Nowhere/Land');
    vi.resetModules();
    const fresh = await import('./date-preferences');
    expect(fresh.getDatePreferences()).toEqual({ dateFormat: 'auto', timeZone: 'auto' });
  });
});
