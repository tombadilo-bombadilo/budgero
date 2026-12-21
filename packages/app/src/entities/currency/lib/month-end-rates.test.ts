import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMonthEndRates } from '@entities/currency/api/useMonthEndRates';
import {
  monthEndDate,
  marketValue,
  monthsWithClosingRates,
  toCustomRates,
  valueAtMonthEnd,
  withCustomMonthEndRates,
} from '@entities/currency/lib/month-end-rates';

describe('month-end rates', () => {
  beforeEach(() => localStorage.clear());

  it('finds the last day of a month', () => {
    expect(monthEndDate('2024-02')).toBe('2024-02-29');
    expect(monthEndDate('2026-12')).toBe('2026-12-31');
  });

  it('only asks for closed months the rate source covers', () => {
    expect(monthsWithClosingRates(['2024-03', '2024-02', '2026-11', '2026-12'], '2026-12')).toEqual(
      ['2024-03', '2026-11']
    );
  });

  it('keeps the booked value for the budget currency and the running month', () => {
    const rates = new Map([['BTC', new Map([['2026-11', 50_000]])]]);
    const base = {
      book: 7,
      native: 100_000_000,
      budgetCurrency: 'USD',
      monthKey: '2026-11',
      currentMonth: '2026-12',
      rates,
    };
    expect(valueAtMonthEnd(base)).toBe(7);
    expect(valueAtMonthEnd({ ...base, foreignCurrency: 'BTC' })).toBe(50_000_000); // 1 BTC (1e8 sats) at $50,000
    expect(valueAtMonthEnd({ ...base, foreignCurrency: 'BTC', monthKey: '2026-12' })).toBe(7);
  });

  it('converts between storage scales', () => {
    // 2.5 EUR (milliunits) at 1.2 → $3.00; 0.001 BTC (sats) into a EUR budget.
    expect(marketValue(2_500, 1.2, 'EUR', 'USD')).toBe(3_000);
    expect(marketValue(100_000, 90_000, 'BTC', 'EUR')).toBe(90_000);
  });

  it('turns quotes into rates and caches closed days', async () => {
    const source = {
      fetchOfficialQuotes: vi.fn(async (currencies: string[], base: string, date: string) => ({
        date,
        quotes: Object.fromEntries(
          currencies.map((c) => [`${base}${c}`, c === 'EUR' ? 0.8 : 0.00002])
        ),
      })),
    };
    const rates = await loadMonthEndRates(source, 'USD', ['USD', 'EUR', 'BTC'], ['2025-01']);
    expect(rates.get('EUR')?.get('2025-01')).toBeCloseTo(1.25);
    expect(rates.get('BTC')?.get('2025-01')).toBeCloseTo(50_000);
    expect(source.fetchOfficialQuotes).toHaveBeenCalledWith(['EUR', 'BTC'], 'USD', '2025-01-31');

    await loadMonthEndRates(source, 'USD', ['EUR', 'BTC'], ['2025-01']);
    expect(source.fetchOfficialQuotes).toHaveBeenCalledTimes(1);
  });

  it('stops at the first failed request', async () => {
    const source = { fetchOfficialQuotes: vi.fn().mockRejectedValue(new Error('offline')) };
    const rates = await loadMonthEndRates(source, 'USD', ['EUR'], ['2025-01', '2025-02']);
    expect(rates.size).toBe(0);
    expect(source.fetchOfficialQuotes).toHaveBeenCalledTimes(1);
  });

  it('puts the own rate on the closing days it covers', () => {
    const own = toCustomRates(
      [
        {
          FromCurrency: 'EUR',
          ToCurrency: 'RSD',
          Rate: 118.836,
          StartDate: '2026-10-15',
          EndDate: null,
        },
      ],
      'RSD'
    );
    const official = new Map([
      [
        'EUR',
        new Map([
          ['2026-09', 117.1],
          ['2026-10', 117.2],
        ]),
      ],
    ]);
    const rates = withCustomMonthEndRates(official, own, ['EUR'], ['2026-09', '2026-10']);
    expect(rates.get('EUR')?.get('2026-09')).toBe(117.1);
    expect(rates.get('EUR')?.get('2026-10')).toBe(118.836);
    // The cached map from the rate source is not changed.
    expect(official.get('EUR')?.get('2026-10')).toBe(117.2);
  });
});
