import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMonthlyAssetHistory, buildNetWorthHistory } from './net-worth-series';

type SeriesAccounts = Parameters<typeof buildNetWorthHistory>[0];

/** One account per entry, opened on 1 March with this balance (in whole units). */
function budget(...entries: [type: string, balance: number][]) {
  const accounts = entries.map(([Type, balance], index) => ({
    ID: index + 1,
    Type,
    BalanceNative: balance * 1000,
    BalanceConverted: balance * 1000,
  })) as SeriesAccounts;
  const ledger = entries.map(([, balance], index) => ({
    AccountId: index + 1,
    Date: '2026-03-01',
    InflowConverted: balance * 1000,
  }));
  return { accounts, ledger };
}

const daily = (...entries: [string, number][]) => {
  const { accounts, ledger } = budget(...entries);
  return buildNetWorthHistory(accounts, ledger, [], 0.25).at(-1);
};
const monthly = (...entries: [string, number][]) => {
  const { accounts, ledger } = budget(...entries);
  return buildMonthlyAssetHistory(accounts, ledger, [], 1).at(-1);
};

describe('overpaid cards and loans in the account-page series', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 2, 15, 12));
  });
  afterEach(() => vi.useRealTimers());

  it('count as assets, day by day', () => {
    expect(daily(['Checking', 1000], ['Credit', 50], ['Loan', -1000])).toMatchObject({
      netWorth: 50_000,
      totalAssets: 1_050_000,
      totalLiabilities: 1_000_000,
      byType: { Checking: 1_000_000, Credit: -50_000, Loan: 1_000_000 },
    });
  });

  it('count as assets, month by month', () => {
    expect(monthly(['Checking', 1000], ['Credit', 50], ['Mortgage', -1000])).toMatchObject({
      netWorth: 50_000,
      totalAssets: 1_050_000,
      totalLiabilities: 1_000_000,
      cash: 1_000_000,
      credit: -50_000,
      loans: 1_000_000,
    });
  });

  it('do not hide what is owed on another card', () => {
    const cards: [string, number][] = [
      ['Credit', 50],
      ['Credit', -200],
    ];
    const totals = { netWorth: -150_000, totalAssets: 50_000, totalLiabilities: 200_000 };
    expect(daily(...cards)).toMatchObject({ ...totals, byType: { Credit: 150_000 } });
    expect(monthly(...cards)).toMatchObject({ ...totals, credit: 150_000 });
  });

  it('keep the point when the rest of the budget is overdrawn', () => {
    // 100 overdrawn and 50 in credit: 50 below zero, not a gap in the chart.
    const entries: [string, number][] = [
      ['Checking', -100],
      ['Credit', 50],
    ];
    expect(daily(...entries)?.netWorth).toBe(-50_000);
    expect(monthly(...entries)?.netWorth).toBe(-50_000);
  });

  it('leave normal debts and empty budgets as they were', () => {
    const debts: [string, number][] = [
      ['Checking', 1000],
      ['Credit', -50],
      ['Loan', -300],
    ];
    const totals = { netWorth: 650_000, totalAssets: 1_000_000, totalLiabilities: 350_000 };
    expect(daily(...debts)).toMatchObject({ ...totals, byType: { Credit: 50_000, Loan: 300_000 } });
    expect(monthly(...debts)).toMatchObject({ ...totals, credit: 50_000, loans: 300_000 });
    expect(daily(['Checking', 0], ['Credit', 0])).toBeUndefined();
    expect(monthly(['Checking', 0], ['Credit', 0])).toBeUndefined();
  });
});
