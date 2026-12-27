import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { monthlyRateFn, monthsToPayoff } from '@budgero/core/browser';
import { AUTO_TIME_ZONE, setTimeZonePreference } from '@shared/lib/date-preferences';
import { buildPayoffSchedule, simulatePayoffSummary } from './payoff-schedule';

describe('payoff schedule with changing rates', () => {
  it('a constant-rate function matches the plain rate exactly', () => {
    const r = 0.06 / 12;
    expect(simulatePayoffSummary(10_000_000, () => r, 200_000)).toEqual(
      simulatePayoffSummary(10_000_000, r, 200_000)
    );
    const fixed = buildPayoffSchedule(10_000_000, r, 200_000, 10_000, 50_000);
    const fn = buildPayoffSchedule(10_000_000, () => r, 200_000, 10_000, 50_000);
    expect(fn.months).toBe(fixed.months);
    expect(fn.interestPaid).toBe(fixed.interestPaid);
  });

  it('charges each month at its own rate', () => {
    // 0% for 12 months, then 2%/month.
    const rate = (i: number) => (i < 12 ? 0 : 0.02);
    const plan = buildPayoffSchedule(1_000_000, rate, 50_000, 0, 0);
    expect(plan.rows[11].interest).toBe(0);
    expect(plan.rows[11].remaining).toBeCloseTo(400_000, 6);
    expect(plan.rows[12].interest).toBeCloseTo(8_000, 6);
    expect(simulatePayoffSummary(1_000_000, rate, 50_000).months).toBe(plan.months);
    expect(plan.interestPaid).toBeGreaterThan(0);
  });

  it('is unreachable when the payment cannot beat a later rate, with no rows', () => {
    const rate = (i: number) => (i < 3 ? 0 : 0.05);
    expect(simulatePayoffSummary(1_000_000, rate, 10_000).months).toBeNull();
    // 5,000 at 0% for 3 months, then 25%/yr, paying 50: never paid off.
    const rising = (i: number) => (i < 3 ? 0 : 0.25 / 12);
    expect(simulatePayoffSummary(5_000_000, rising, 50_000)).toEqual({ months: null });
    expect(buildPayoffSchedule(5_000_000, rising, 50_000, 0, 0)).toEqual({
      rows: [],
      months: null,
    });
  });

  it('lets a falling rate decide instead of month 0 alone', () => {
    // 5,000 at 24%/yr now (interest 100 > payment 90), 0% from month 2.
    const falling = (i: number) => (i < 2 ? 0.02 : 0);
    const summary = simulatePayoffSummary(5_000_000, falling, 90_000);
    expect(summary.months).toBe(58);
    // Same answer as the account page's projection (core).
    expect(monthsToPayoff(5_000_000, 90_000, falling)).toBe(58);
    const plan = buildPayoffSchedule(5_000_000, falling, 90_000, 0, 0);
    expect(plan.months).toBe(58);
    expect(plan.rows).toHaveLength(58);
    expect(plan.rows[57].remaining).toBeLessThan(1e-7);
    // A single fixed rate the payment can't beat is still rejected up front.
    expect(simulatePayoffSummary(5_000_000, 0.02, 90_000).months).toBeNull();
  });
});

describe('payoff schedule dates', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    setTimeZonePreference(AUTO_TIME_ZONE);
    vi.useRealTimers();
  });

  /** Row dates of a 0% plan of 1,000 a month opened on the given local day. */
  function rowDates(year: number, month: number, day: number, payments: number): string[] {
    vi.setSystemTime(new Date(year, month - 1, day, 12));
    const plan = buildPayoffSchedule(payments * 1_000_000, 0, 1_000_000, 0, 0);
    expect(plan.months).toBe(payments);
    return plan.rows.map((row) => row.dateISO);
  }

  it('shows every month once when opened on the 31st', () => {
    expect(rowDates(2027, 1, 31, 12)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
      '2027-05-31',
      '2027-06-30',
      '2027-07-31',
      '2027-08-31',
      '2027-09-30',
      '2027-10-31',
      '2027-11-30',
      '2027-12-31',
    ]);
  });

  it('uses the last day of February from the 29th and 30th', () => {
    expect(rowDates(2027, 1, 30, 3)).toEqual(['2027-01-30', '2027-02-28', '2027-03-30']);
    expect(rowDates(2027, 1, 29, 3)).toEqual(['2027-01-29', '2027-02-28', '2027-03-29']);
    // Leap year: the 29th exists in 2028, not in 2029.
    const fromJanuary = rowDates(2028, 1, 29, 15);
    expect(fromJanuary.slice(0, 3)).toEqual(['2028-01-29', '2028-02-29', '2028-03-29']);
    expect(fromJanuary.slice(12)).toEqual(['2029-01-29', '2029-02-28', '2029-03-29']);
    const fromLeapDay = rowDates(2028, 2, 29, 14);
    expect(fromLeapDay.slice(0, 2)).toEqual(['2028-02-29', '2028-03-29']);
    expect(fromLeapDay.slice(11)).toEqual(['2029-01-29', '2029-02-28', '2029-03-29']);
  });

  it('goes over the year end from 31 December', () => {
    expect(rowDates(2027, 12, 31, 4)).toEqual([
      '2027-12-31',
      '2028-01-31',
      '2028-02-29',
      '2028-03-31',
    ]);
  });

  it('keeps the day in the middle and at the start of a month', () => {
    expect(rowDates(2027, 1, 15, 3)).toEqual(['2027-01-15', '2027-02-15', '2027-03-15']);
    expect(rowDates(2027, 1, 1, 3)).toEqual(['2027-01-01', '2027-02-01', '2027-03-01']);
  });

  it('labels each row with the month of its date', () => {
    const label = (year: number, month: number) =>
      new Date(year, month - 1, 15).toLocaleDateString(undefined, {
        month: 'short',
        year: 'numeric',
      });
    for (const day of [1, 31]) {
      vi.setSystemTime(new Date(2027, 0, day, 12));
      const plan = buildPayoffSchedule(3_000_000, 0, 1_000_000, 0, 0);
      expect(plan.rows.map((row) => row.label)).toEqual([
        label(2027, 1),
        label(2027, 2),
        label(2027, 3),
      ]);
    }
  });

  it('shows a rate change on 1 February in the February row', () => {
    vi.setSystemTime(new Date(2027, 0, 31, 12));
    // 12% a year (1% a month), 24% (2% a month) from 1 February.
    const rate = monthlyRateFn(
      [{ rate_annual: 12 }, { effective_date: '2027-02-01', rate_annual: 24 }],
      '2027-01-31'
    );
    const [january, february] = buildPayoffSchedule(12_000_000, rate, 1_000_000, 0, 0).rows;
    // 12,000 at 1% is 120, leaving 11,120; 11,120 at 2% is 222.40.
    expect(january.interest).toBeCloseTo(120_000, 6);
    expect(january.remaining).toBeCloseTo(11_120_000, 6);
    expect(february.interest).toBeCloseTo(222_400, 6);
    expect([january.dateISO, february.dateISO]).toEqual(['2027-01-31', '2027-02-28']);
  });

  it("starts from today in the user's time zone setting", () => {
    // 31 January 04:00 in Los Angeles, 1 February 01:00 in Auckland.
    vi.setSystemTime(new Date('2027-01-31T12:00:00Z'));
    const dates = () =>
      buildPayoffSchedule(2_000_000, 0, 1_000_000, 0, 0).rows.map((row) => row.dateISO);
    setTimeZonePreference('America/Los_Angeles');
    expect(dates()).toEqual(['2027-01-31', '2027-02-28']);
    setTimeZonePreference('Pacific/Auckland');
    expect(dates()).toEqual(['2027-02-01', '2027-03-01']);
  });
});
