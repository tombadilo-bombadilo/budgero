import { describe, expect, it } from 'vitest';
import { parseISO } from 'date-fns';
import type { ValuedAccount } from '@entities/account/lib/valued-balances';
import { valueDailyBalances } from '@entities/account/lib/valued-balances';
import {
  rateSampleDates,
  rateOnOrBefore,
  toDailyRates,
} from '@entities/currency/lib/month-end-rates';

const day = (iso: string) => parseISO(iso);

describe('valueDailyBalances', () => {
  // 0.5 BTC (sats) bought on Jan 2 for $20,000; a rate update on Jan 4
  // booked +$5,000. Today (Jan 5) the account stores $30,000.
  const btc = {
    ID: 1,
    Type: 'Crypto',
    Currency: 'BTC',
    BalanceNative: 50_000_000,
    BalanceConverted: 30_000_000,
  } as unknown as ValuedAccount;
  const rows = [{ AccountId: 1, Date: '2026-01-02', Net: 20_000_000, NetNative: 50_000_000 }];
  const revaluations = [{ AccountID: 1, Date: '2026-01-04 08:00:00', DeltaConverted: 5_000_000 }];

  it('uses the booked balance plus rate changes when no rate is known', () => {
    const { byAccount } = valueDailyBalances(
      [btc],
      rows,
      revaluations,
      day('2026-01-01'),
      day('2026-01-05')
    );
    expect(byAccount.get(1)).toEqual([0, 20_000_000, 20_000_000, 25_000_000, 25_000_000]);
  });

  it('values past days at sampled rates and today at the stored rate', () => {
    const rates = toDailyRates(
      new Map([
        [
          'BTC',
          new Map([
            ['2026-01-02', 40_000],
            ['2026-01-03', 44_000],
          ]),
        ],
      ])
    );
    const { byAccount } = valueDailyBalances(
      [btc],
      rows,
      revaluations,
      day('2026-01-01'),
      day('2026-01-06'),
      { budgetCurrency: 'USD', rates, today: '2026-01-05' }
    );
    expect(byAccount.get(1)).toEqual([
      0, // Jan 1: no BTC yet
      20_000_000, // 0.5 × 40,000
      22_000_000, // 0.5 × 44,000
      22_000_000, // Jan 4 holds the Jan 3 rate
      30_000_000, // today: stored balance
      30_000_000, // after today: today's rate
    ]);
  });

  it('keeps accounts in the budget currency at their booked balance', () => {
    const usd = {
      ID: 2,
      Type: 'Checking',
      Currency: 'USD',
      BalanceNative: 5,
      BalanceConverted: 5,
    } as unknown as ValuedAccount;
    const { byAccount } = valueDailyBalances(
      [usd],
      [{ AccountId: 2, Date: '2026-01-01', Net: 5, NetNative: 5 }],
      [],
      day('2026-01-01'),
      day('2026-01-02'),
      { budgetCurrency: 'USD', rates: new Map(), today: '2026-01-02' }
    );
    expect(byAccount.get(2)).toEqual([5, 5]);
  });
});

describe('daily rate samples', () => {
  it('asks every day for short windows and caps long ones', () => {
    expect(rateSampleDates('2026-01-01', '2026-01-04')).toEqual([
      '2026-01-01',
      '2026-01-02',
      '2026-01-03',
    ]);
    expect(rateSampleDates('2025-12-11', '2026-12-11').length).toBeLessThanOrEqual(54);
    expect(rateSampleDates('2023-12-11', '2026-12-11').length).toBeLessThanOrEqual(36);
    expect(rateSampleDates('2023-12-11', '2026-12-11')[0]).toBe('2024-03-06');
  });

  it('does not hold a rate for more than about a month', () => {
    const rates = toDailyRates(new Map([['EUR', new Map([['2026-01-01', 1.1]])]]));
    expect(rateOnOrBefore(rates, 'EUR', '2026-01-20')).toBe(1.1);
    expect(rateOnOrBefore(rates, 'EUR', '2026-03-01')).toBeNull();
    expect(rateOnOrBefore(rates, 'EUR', '2025-12-31')).toBeNull();
  });
});

describe('periodStart', () => {
  it('steps a week back for 1W instead of a whole month', async () => {
    const { periodStart } = await import('@entities/account/lib/net-worth-series');
    const now = parseISO('2026-12-11');
    expect(periodStart(7 / 30, now)).toEqual(parseISO('2026-12-04'));
    expect(periodStart(1, now)).toEqual(parseISO('2026-11-11'));
    expect(periodStart(3, now)).toEqual(parseISO('2026-09-11'));
  });
});
