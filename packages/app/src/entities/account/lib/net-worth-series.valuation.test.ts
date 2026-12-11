import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMonthlyAssetHistory } from '@entities/account/lib/net-worth-series';

describe('buildMonthlyAssetHistory valuation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 15, 12));
  });
  afterEach(() => vi.useRealTimers());

  const btc = {
    ID: 1,
    Type: 'Crypto',
    Currency: 'BTC',
    BalanceNative: 50_000_000, // 0.5 BTC in sats
    BalanceConverted: 48_000_000,
  } as Parameters<typeof buildMonthlyAssetHistory>[0][number];
  const ledger = [
    { AccountId: 1, Date: '2026-01-10', InflowConverted: 20_000_000, NativeNet: 50_000_000 },
  ];
  const revaluations = [{ AccountID: 1, Date: '2026-02-01', DeltaConverted: 28_000_000 }];
  const rates = new Map([
    [
      'BTC',
      new Map([
        ['2026-01', 40_000],
        ['2026-02', 60_000],
      ]),
    ],
  ]);

  // Months before the first balance are left out of the chart.
  it('values crypto at the closing rate of each closed month', () => {
    const points = buildMonthlyAssetHistory([btc], ledger, revaluations, 4, {
      budgetCurrency: 'USD',
      rates,
      currentMonth: '2026-03',
    });
    expect(points.map((p) => [p.month, p.crypto])).toEqual([
      ['2026-01', 20_000_000],
      ['2026-02', 30_000_000],
      ['2026-03', 48_000_000],
    ]);
  });

  it('keeps booked values without a valuation', () => {
    const points = buildMonthlyAssetHistory([btc], ledger, revaluations, 4);
    expect(points.map((p) => p.crypto)).toEqual([20_000_000, 48_000_000, 48_000_000]);
  });
});
