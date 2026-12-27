import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computePayoffDate,
  isFutureDate,
  formatDateISO,
  formatDueLabel,
  parseDateKey,
} from './date-utils';

function isoOffsetDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return formatDateISO(d);
}

describe('isFutureDate', () => {
  it('does not flag today as future (regression: today kept showing the future badge)', () => {
    expect(isFutureDate(isoOffsetDays(0))).toBe(false);
  });

  it('does not flag yesterday as future', () => {
    expect(isFutureDate(isoOffsetDays(-1))).toBe(false);
  });

  it('flags tomorrow as future', () => {
    expect(isFutureDate(isoOffsetDays(1))).toBe(true);
  });

  it('accepts a Date as well as an ISO string', () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect(isFutureDate(tomorrow)).toBe(true);
  });

  it('returns false for empty or invalid input', () => {
    expect(isFutureDate(null)).toBe(false);
    expect(isFutureDate('')).toBe(false);
    expect(isFutureDate('not-a-date')).toBe(false);
  });
});

describe('formatDueLabel', () => {
  const now = new Date(2026, 7, 18, 18, 30); // Aug 18 2026, evening local time
  it('labels by calendar day, not elapsed hours', () => {
    expect(formatDueLabel('2026-08-18', now)).toBe('today');
    expect(formatDueLabel('2026-08-19', now)).toBe('tomorrow');
    expect(formatDueLabel('2026-08-17', now)).toBe('yesterday');
    expect(formatDueLabel('2026-08-21', now)).toBe('in 3 days');
    expect(formatDueLabel('2026-08-10', now)).toBe('8 days ago');
    expect(formatDueLabel('garbage', now)).toBe('garbage');
  });
});

describe('computePayoffDate', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    // Opened on, payments, payoff date.
    ['2027-01-31', 13, '2028-02-29'],
    ['2027-01-31', 1, '2027-02-28'],
    ['2027-01-30', 1, '2027-02-28'],
    ['2027-01-29', 1, '2027-02-28'],
    ['2028-01-29', 1, '2028-02-29'],
    ['2028-01-29', 13, '2029-02-28'],
    ['2028-02-29', 12, '2029-02-28'],
    ['2027-12-31', 2, '2028-02-29'],
    ['2027-01-15', 13, '2028-02-15'],
    ['2027-01-31', 0, '2027-01-31'],
  ])('from %s after %i months is %s', (opened, months, payoff) => {
    vi.setSystemTime(parseDateKey(opened)!);
    expect(computePayoffDate(months)).toBe(payoff);
  });

  it('is null when the debt is never paid off', () => {
    expect(computePayoffDate(null)).toBeNull();
  });
});
