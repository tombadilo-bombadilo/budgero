/**
 * Both legs of a transfer are worth the same in the budget currency
 * (services/transactions/transfer-balance.ts), whatever path writes them: a
 * new transfer, the transfer rate dialog (rate or the two amounts), an edit of
 * one leg, rate resyncs, custom rates and currency changes. What an exchange
 * really cost shows when the foreign account is revalued, in the account and
 * in Ready to Assign together.
 */
import { describe, expect, it } from 'vitest';
import { NodeSqlJsAdapter, ServiceManager, type DatabaseAdapter } from '../src';
import { getLocalDateString } from '../src/utils/date';
import { checkCashConservation } from '../parity/cash-invariant.mjs';

type Services = ReturnType<ServiceManager['getServices']>;

const TODAY = getLocalDateString();
const MONTH = TODAY.slice(0, 7);

interface World {
  adapter: NodeSqlJsAdapter;
  s: Services;
  b: number;
  usd: number;
  eur: number;
  rsd: number;
  transfers: number;
}

/** A USD budget with 100 USD of income, an empty EUR and an empty RSD account. */
async function world(): Promise<World> {
  const adapter = await NodeSqlJsAdapter.create();
  const sm = new ServiceManager();
  await sm.initialize(adapter as DatabaseAdapter);
  const s = sm.getServices();
  const b = await s.budgets.createBudget({
    name: 'Transfers',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  await s.currency.saveRate('EUR', 'USD', 1.0843, TODAY, b);
  await s.currency.saveRate('RSD', 'USD', 0.01, TODAY, b);
  const categories = s.categories.getAllCategories(b);
  const income = categories.find((c) => c.Name === 'Income')!.ID;
  const transfers = categories.find((c) => c.Name === 'Transfers')!.ID;
  const usd = (await s.accounts.createAccount('USD', b, 'checking', 'USD', 0)).ID;
  const eur = (await s.accounts.createAccount('EUR', b, 'checking', 'EUR', 0)).ID;
  const rsd = (await s.accounts.createAccount('RSD', b, 'checking', 'RSD', 0)).ID;
  await s.transactions.addTransaction(100_000, 0, usd, income, b, TODAY, 'pay');
  return { adapter, s, b, usd, eur, rsd, transfers };
}

let sequence = 0;
/** What two statements show: `sent` left one account, `received` arrived in the other. */
async function transfer(
  w: World,
  from: number,
  sent: number,
  to: number,
  received: number,
  options: { sentDate?: string; receivedDate?: string; receivedRate?: number } = {}
) {
  const id = `pair-${++sequence}`;
  const out = await w.s.transactions.addTransaction(
    0,
    sent,
    from,
    w.transfers,
    w.b,
    options.sentDate ?? TODAY,
    'out',
    id
  );
  const into = await w.s.transactions.addTransaction(
    received,
    0,
    to,
    w.transfers,
    w.b,
    options.receivedDate ?? TODAY,
    'in',
    id,
    undefined,
    null,
    options.receivedRate
  );
  return { id, out, into };
}

const row = (w: World, id: number) => w.s.transactions.getTransactionByID(id);
const sentValue = (w: World, id: number) => row(w, id).OutflowConverted;
const receivedValue = (w: World, id: number) => row(w, id).InflowConverted;
/** Cash in the budget: the converted balances of the on-budget accounts. */
const cash = (w: World) =>
  (
    w.adapter
      .prepare('SELECT SUM(BalanceConverted) total FROM accounts WHERE BudgetID = ? AND OnBudget')
      .all(w.b)[0] as { total: number }
  ).total;
const readyToAssign = (w: World) => w.s.monthlyBudgets.getReadyToAssign(w.b);

function cashViolations(w: World) {
  const months = [MONTH];
  const budget = { [MONTH]: w.s.monthlyBudgets.getMonthlyBudget(MONTH, w.b) };
  const map = w.s.monthlyBudgets.getReadyToAssignBreakdownMap(w.b, months);
  return checkCashConservation(
    { adapter: w.adapter },
    w.b,
    months,
    { mode: 'cumulative', budget: budget as never, rta: { [MONTH]: map.get(MONTH) } as never },
    { today: TODAY }
  ).violations;
}

describe('a new transfer between two currencies', () => {
  it('values the foreign received leg at what was sent', async () => {
    const w = await world();
    const t = await transfer(w, w.usd, 25_000, w.eur, 22_060);
    expect(sentValue(w, t.out)).toBe(25_000);
    expect(receivedValue(w, t.into)).toBe(25_000);
    // The rate follows from the two amounts; it is not a user override.
    expect(row(w, t.into).ExchangeRate).toBeCloseTo(25 / 22.06, 10);
    expect(Boolean(row(w, t.into).ExchangeRateOverride)).toBe(false);
    expect(w.s.accounts.getAccount(w.eur)).toMatchObject({
      BalanceNative: 22_060,
      BalanceConverted: 25_000,
    });
    expect(cash(w)).toBe(100_000);
    expect(readyToAssign(w)).toBe(100_000);
  });

  it('values the foreign sent leg at what was received in the budget currency', async () => {
    const w = await world();
    await transfer(w, w.usd, 50_000, w.eur, 46_000);
    const back = await transfer(w, w.eur, 20_000, w.usd, 21_000);
    expect(receivedValue(w, back.into)).toBe(21_000);
    expect(sentValue(w, back.out)).toBe(21_000);
    expect(row(w, back.out).ExchangeRate).toBeCloseTo(1.05, 10);
  });

  it('values two foreign legs at the sending leg, at its market rate', async () => {
    const w = await world();
    await transfer(w, w.usd, 50_000, w.eur, 46_000);
    const t = await transfer(w, w.eur, 10_000, w.rsd, 1_100_000);
    // 10 EUR at 1.0843; the RSD leg takes that value (market: 11.00 USD).
    expect(sentValue(w, t.out)).toBe(10_843);
    expect(receivedValue(w, t.into)).toBe(10_843);
    expect(row(w, t.out).ExchangeRate).toBeCloseTo(1.0843, 10);
  });

  it('lets a rate the user set on one of two foreign legs carry the value', async () => {
    const w = await world();
    await transfer(w, w.usd, 50_000, w.eur, 46_000);
    const t = await transfer(w, w.eur, 10_000, w.rsd, 1_100_000, { receivedRate: 0.0105 });
    expect(receivedValue(w, t.into)).toBe(11_550);
    expect(sentValue(w, t.out)).toBe(11_550);
    expect(Boolean(row(w, t.into).ExchangeRateOverride)).toBe(true);
    expect(Boolean(row(w, t.out).ExchangeRateOverride)).toBe(false);
  });

  it('values one foreign currency on two dates the same', async () => {
    const w = await world();
    const second = (await w.s.accounts.createAccount('EUR 2', w.b, 'checking', 'EUR', 0)).ID;
    await w.s.currency.saveRate('EUR', 'USD', 1.2, '2026-01-05', w.b);
    await w.s.currency.saveRate('EUR', 'USD', 1.1, '2026-01-08', w.b);
    await transfer(w, w.usd, 50_000, w.eur, 46_000, {
      sentDate: '2026-01-02',
      receivedDate: '2026-01-02',
    });
    const t = await transfer(w, w.eur, 10_000, second, 10_000, {
      sentDate: '2026-01-05',
      receivedDate: '2026-01-08',
    });
    expect(sentValue(w, t.out)).toBe(12_000);
    expect(receivedValue(w, t.into)).toBe(12_000);
  });
});

describe('edits keep both legs at one value', () => {
  it('the transfer rate dialog: new amounts, then a new rate', async () => {
    const w = await world();
    const t = await transfer(w, w.usd, 25_000, w.eur, 22_060);

    await w.s.transactions.updateTransferAmounts(t.id, 25_000, 10_000);
    expect(row(w, t.into).InflowNative).toBe(10_000);
    expect(receivedValue(w, t.into)).toBe(25_000);
    expect(row(w, t.into).ExchangeRate).toBeCloseTo(2.5, 10);
    expect(cash(w)).toBe(100_000);
    expect(readyToAssign(w)).toBe(100_000);

    await w.s.transactions.updateTransferRate(t.id, 0.9);
    expect(row(w, t.into).InflowNative).toBe(22_500);
    expect(receivedValue(w, t.into)).toBe(25_000);
    expect(cash(w)).toBe(100_000);
    expect(readyToAssign(w)).toBe(100_000);
  });

  it('a register edit of the received amount keeps the value that was sent', async () => {
    const w = await world();
    const t = await transfer(w, w.usd, 25_000, w.eur, 22_060);
    await w.s.transactions.updateTransactionColumn(t.into, 'InflowNative', 10_000);
    expect(sentValue(w, t.out)).toBe(25_000);
    expect(receivedValue(w, t.into)).toBe(25_000);
    expect(cash(w)).toBe(readyToAssign(w));
  });

  it('a register edit of the sent amount moves both legs', async () => {
    const w = await world();
    const t = await transfer(w, w.usd, 25_000, w.eur, 10_000);
    await w.s.transactions.updateTransactionColumn(t.out, 'OutflowNative', 50_000);
    expect(row(w, t.into).InflowNative).toBe(20_000);
    expect(sentValue(w, t.out)).toBe(50_000);
    expect(receivedValue(w, t.into)).toBe(50_000);
    expect(cash(w)).toBe(readyToAssign(w));
  });

  it('a custom rate re-values the anchor and the other leg follows', async () => {
    const w = await world();
    await transfer(w, w.usd, 50_000, w.eur, 46_000);
    const t = await transfer(w, w.eur, 10_000, w.rsd, 1_100_000);
    await w.s.currency.addCustomRate('EUR', 'USD', 1.2, '2020-01-01', null, w.b);
    expect(sentValue(w, t.out)).toBe(12_000);
    expect(receivedValue(w, t.into)).toBe(12_000);
  });

  it('a rate that arrives later re-values a pending transfer on both legs', async () => {
    const w = await world();
    const date = '2026-02-03';
    await transfer(w, w.usd, 50_000, w.eur, 46_000);
    // No EUR or RSD rate for this date yet: 1:1 placeholders, marked pending.
    const t = await transfer(w, w.eur, 10_000, w.rsd, 1_100_000, {
      sentDate: date,
      receivedDate: date,
    });
    expect(sentValue(w, t.out)).toBe(receivedValue(w, t.into));
    await w.s.currency.saveRate('EUR', 'USD', 1.1, date, w.b);
    await w.s.currency.saveRate('RSD', 'USD', 0.01, date, w.b);
    await w.s.currency.resyncPendingConversions(w.b);
    expect(sentValue(w, t.out)).toBe(11_000);
    expect(receivedValue(w, t.into)).toBe(11_000);
  });
});

describe('what the exchange cost shows after the revaluation', () => {
  it('cash and Ready to Assign fall together, and a deleted transfer gives it back', async () => {
    const w = await world();
    const t = await transfer(w, w.usd, 25_000, w.eur, 22_060);
    await w.s.transactions.updateTransferAmounts(t.id, 25_000, 10_000);
    expect(cash(w)).toBe(100_000);
    expect(readyToAssign(w)).toBe(100_000);

    // 10 EUR are worth 10.84 USD at the market (whole cents): the 14.16 USD
    // the exchange cost leave the account's value and Ready to Assign in the
    // same step.
    expect(await w.s.currency.revalueAccounts(w.b)).toBe(1);
    expect(w.s.accounts.getAccount(w.eur).BalanceConverted).toBe(10_840);
    expect(cash(w)).toBe(85_840);
    expect(readyToAssign(w)).toBe(85_840);
    expect(w.s.monthlyBudgets.getReadyToAssignBreakdown(w.b).revaluations).toBe(-14_160);
    expect(cashViolations(w)).toEqual([]);

    // The transfer never happened after all: nothing is left behind.
    w.s.transactions.deleteTransaction(t.out);
    await w.s.currency.revalueAccounts(w.b);
    expect(w.s.accounts.getAccount(w.eur)).toMatchObject({ BalanceNative: 0, BalanceConverted: 0 });
    expect(w.s.currency.getRevaluationSummary(w.eur).total).toBe(0);
    expect(cash(w)).toBe(100_000);
    expect(readyToAssign(w)).toBe(100_000);
    expect(cashViolations(w)).toEqual([]);
  });
});

describe('the cash check', () => {
  it('reports a transfer whose legs differ in budget value', async () => {
    const w = await world();
    const t = await transfer(w, w.usd, 25_000, w.eur, 10_000);
    expect(cashViolations(w)).toEqual([]);

    // What builds before format 9 stored: each leg at its own market rate.
    w.adapter
      .prepare(
        'UPDATE transactions SET InflowConverted = 10843, ExchangeRate = 1.0843 WHERE ID = ?'
      )
      .run(t.into);
    w.s.transactions.recalculateAccountBalances([w.eur]);
    const violations = cashViolations(w);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ month: MONTH, residual: -14_157, transferPair: t.id });
  });
});
