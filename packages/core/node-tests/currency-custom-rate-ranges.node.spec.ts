/**
 * Characterization tests for CurrencyService before currency/index.ts is
 * split: updateCustomRate recalculates the union of the old and new date
 * ranges (move, shrink, open-ended both ways), and getClosestCachedRate picks
 * the newest cached rate on or before a date, in either direction, with no
 * freshness window. Official rates are stored locally and fetch is stubbed to
 * fail, so nothing reaches the network. "Today" is pinned to 2026-03-15
 * (06:00 UTC, the same date in every zone from UTC-10 to UTC+13): custom
 * rates that cover today also revalue the account balance.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeSqlJsAdapter, ServiceManager, asMilli, setClock, type DatabaseAdapter } from '../src';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('network disabled in this spec')))
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  setClock(null);
});

async function setup() {
  const adapter: DatabaseAdapter = await NodeSqlJsAdapter.create();
  const sm = new ServiceManager();
  await sm.initialize(adapter);
  const s = sm.getServices();
  const b = await s.budgets.createBudget({
    name: 'Custom rates',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  return { s, b };
}

const DATES = ['2026-01-05', '2026-01-15', '2026-01-25', '2026-02-05', '2026-02-15'] as const;

async function ledger() {
  setClock(Date.parse('2026-03-15T06:00:00Z'));
  const { s, b } = await setup();
  const eur = (await s.accounts.createAccount('EUR', b, 'checking', 'EUR', asMilli(0))).ID;
  const group = s.categories.addCategoryGroup('Spend', b);
  const food = s.categories.addCategory(group, b, 'Food');
  for (const date of [...DATES, '2026-01-26']) s.currency.saveRate('EUR', 'USD', 1.1, date, b);
  const ids: Record<string, number> = {};
  for (const date of DATES) {
    ids[date] = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(10_000),
      eur,
      food,
      b,
      date,
      date
    );
  }
  // A hand-set rate is never recalculated.
  ids.pinned = await s.transactions.addTransaction(
    asMilli(0),
    asMilli(10_000),
    eur,
    food,
    b,
    '2026-01-26',
    'pinned',
    '',
    undefined,
    null,
    1.5
  );
  /** Budget amount (USD milliunits) per row, in date order, then the pinned row. */
  const converted = () =>
    [...DATES, 'pinned'].map((key) => s.transactions.getTransactionByID(ids[key]).OutflowConverted);
  const balance = () => s.accounts.getAccount(eur).BalanceConverted;
  return { s, b, eur, ids, converted, balance };
}

describe('updateCustomRate recalculates the old and new ranges together', () => {
  it('moving the range resets rows that left it and converts rows that entered it', async () => {
    const { s, b, converted, balance } = await ledger();
    expect(converted()).toEqual([11_000, 11_000, 11_000, 11_000, 11_000, 15_000]);

    const { id, recalculated: added } = await s.currency.addCustomRate(
      'EUR',
      'USD',
      2,
      '2026-01-10',
      '2026-01-20',
      b
    );
    expect(added).toBe(1);
    expect(converted()).toEqual([11_000, 20_000, 11_000, 11_000, 11_000, 15_000]);

    // Old 01-10..01-20, new 01-20..02-10: the union 01-10..02-10 is recalculated.
    expect(await s.currency.updateCustomRate(id, 3, '2026-01-20', '2026-02-10', b)).toEqual({
      recalculated: 3,
    });
    expect(converted()).toEqual([11_000, 11_000, 30_000, 30_000, 11_000, 15_000]);
    expect(balance()).toBe(-(11_000 + 11_000 + 30_000 + 30_000 + 11_000 + 15_000));

    // Shrink to one day: rows in the old range but outside the new one go back.
    expect(await s.currency.updateCustomRate(id, 4, '2026-01-25', '2026-01-25', b)).toEqual({
      recalculated: 2,
    });
    expect(converted()).toEqual([11_000, 11_000, 40_000, 11_000, 11_000, 15_000]);
  });

  it('an open-ended range on either side recalculates everything after the earlier start', async () => {
    const { s, b, eur, converted, balance } = await ledger();
    const { id } = await s.currency.addCustomRate('EUR', 'USD', 2, '2026-01-20', '2026-01-30', b);
    expect(converted()).toEqual([11_000, 11_000, 20_000, 11_000, 11_000, 15_000]);

    // New range has no end: union 01-20..open.
    expect(await s.currency.updateCustomRate(id, 3, '2026-02-01', null, b)).toEqual({
      recalculated: 3,
    });
    expect(converted()).toEqual([11_000, 11_000, 11_000, 30_000, 30_000, 15_000]);

    // Old range had no end, new one ends 02-10: still open, so 02-15 goes back.
    expect(await s.currency.updateCustomRate(id, 5, '2026-01-01', '2026-02-10', b)).toEqual({
      recalculated: 5,
    });
    expect(converted()).toEqual([50_000, 50_000, 50_000, 50_000, 11_000, 15_000]);
    // The open-ended rate covered today (2026-03-15), so the first update
    // revalued the balance to -60.00 EUR x 3 = -180.00 USD (delta -72.00). The
    // closed range no longer covers today and no official rate is cached for
    // it, so that revaluation stays in the balance on top of the row sum.
    expect(balance()).toBe(-(4 * 50_000 + 11_000 + 15_000) - 72_000);
    expect(s.currency.getRevaluationHistory(eur)).toEqual([
      { Date: '2026-03-15', OldRate: 1.8, NewRate: 3, DeltaConverted: -72_000 },
    ]);
    expect(s.currency.getBudgetRevaluationTotal(b)).toBe(-72_000);
    expect(s.currency.getCustomRatesForBudget(b)).toMatchObject([
      {
        ID: id,
        FromCurrency: 'EUR',
        ToCurrency: 'USD',
        Rate: 5,
        StartDate: '2026-01-01',
        EndDate: '2026-02-10',
      },
    ]);
  });

  it('a reverse-direction custom rate is applied as its reciprocal', async () => {
    const { s, b, converted } = await ledger();
    const { id } = await s.currency.addCustomRate('USD', 'EUR', 0.5, '2026-02-01', null, b);
    expect(converted()).toEqual([11_000, 11_000, 11_000, 20_000, 20_000, 15_000]);
    expect(await s.currency.updateCustomRate(id, 0.25, '2026-02-10', null, b)).toEqual({
      recalculated: 2,
    });
    expect(converted()).toEqual([11_000, 11_000, 11_000, 11_000, 40_000, 15_000]);
  });
});

describe('getClosestCachedRate', () => {
  it('uses the newest rate on or before the date, with no freshness window', async () => {
    const { s, b } = await setup();
    s.currency.saveRate('EUR', 'USD', 1.1, '2026-01-01', b);
    s.currency.saveRate('EUR', 'USD', 1.2, '2026-03-01', b);

    expect(s.currency.getClosestCachedRate('EUR', 'USD', '2025-12-31', b)).toBeNull();
    expect(s.currency.getClosestCachedRate('EUR', 'USD', '2026-01-01', b)).toBe(1.1);
    expect(s.currency.getClosestCachedRate('EUR', 'USD', '2026-02-28', b)).toBe(1.1);
    expect(s.currency.getClosestCachedRate('EUR', 'USD', '2026-03-01', b)).toBe(1.2);
    // Months after the last rate still get it (getLocalRate would not).
    expect(s.currency.getClosestCachedRate('EUR', 'USD', '2026-12-31', b)).toBe(1.2);
    expect(s.currency.getClosestCachedRate('EUR', 'EUR', '2026-12-31', b)).toBe(1);
    expect(s.currency.getClosestCachedRate('GBP', 'USD', '2026-12-31', b)).toBeNull();
  });

  it('falls back to the reciprocal only when no direct rate exists', async () => {
    const { s, b } = await setup();
    s.currency.saveRate('EUR', 'USD', 1.25, '2026-01-01', b);
    expect(s.currency.getClosestCachedRate('USD', 'EUR', '2026-02-01', b)).toBe(1 / 1.25);

    // An older direct rate wins over a newer reciprocal one.
    s.currency.saveRate('USD', 'EUR', 0.5, '2025-06-01', b);
    expect(s.currency.getClosestCachedRate('USD', 'EUR', '2026-02-01', b)).toBe(0.5);
    // Before the direct rate's date only the reciprocal is left... and it is
    // newer than the date too, so nothing is found.
    expect(s.currency.getClosestCachedRate('USD', 'EUR', '2025-05-31', b)).toBeNull();
  });

  it('is scoped to the budget', async () => {
    const { s, b } = await setup();
    const other = await s.budgets.createBudget({
      name: 'Other',
      display_currency: 'USD',
      badge_icon: 'dollar',
      number_format: '123,456.78',
      create_default_categories: false,
    });
    s.currency.saveRate('EUR', 'USD', 1.1, '2026-01-01', b);
    expect(s.currency.getClosestCachedRate('EUR', 'USD', '2026-02-01', other)).toBeNull();
  });
});
