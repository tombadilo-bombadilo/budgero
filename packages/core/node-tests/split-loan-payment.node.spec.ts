import { beforeEach, describe, expect, it } from 'vitest';
import { NodeSqlJsAdapter, ServiceManager, runAtFormat, type Services } from '../src';
import { asMilli } from '../src/money';
import type { SplitInput } from '../src/services/transactions/split-service';

/**
 * A split line that pays an on-budget loan or mortgage counts as spending in
 * the loan's linked category, up to the debt still owed, like a non-split
 * transfer to the same loan (format 11). The rest of a payment is a plain
 * transfer. The mirror row in the loan stays in Transfers.
 */

const m = (value: number) => asMilli(Math.round(value * 1000));
const DATE = '2026-03-10';
const MONTH = '2026-03';

interface Env {
  adapter: NodeSqlJsAdapter;
  s: Services;
  budgetId: number;
  checking: number;
  savings: number;
  interest: number;
  account: (
    name: string,
    type: string,
    balance: number,
    options?: AccountOptions
  ) => Promise<number>;
}
interface AccountOptions {
  onBudget?: boolean;
  currency?: string;
}

async function setup(): Promise<Env> {
  const adapter = await NodeSqlJsAdapter.create();
  const manager = new ServiceManager();
  await manager.initialize(adapter);
  const s = manager.getServices();
  const budgetId = await s.budgets.createBudget({
    name: 'Loans',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  const account: Env['account'] = async (name, type, balance, options = {}) => {
    const id = (
      await s.accounts.createAccount(
        name,
        budgetId,
        type,
        options.currency ?? 'USD',
        m(0),
        undefined,
        options.onBudget ?? true,
        'Initial Balance',
        '2026-01-01'
      )
    ).ID;
    if (balance) {
      const loan = ['Loan', 'Mortgage'].includes(type);
      const name = loan ? 'Transfers' : 'Income';
      const category = s.categories.getAllCategories(budgetId).find((c) => c.Name === name)!.ID;
      await s.transactions.addTransaction(
        m(Math.max(balance, 0)),
        m(Math.max(-balance, 0)),
        id,
        category,
        budgetId,
        '2026-03-01',
        'Opening'
      );
    }
    return id;
  };
  const checking = await account('Checking', 'Checking', 5000);
  const savings = await account('Savings', 'Savings', 0);
  const group = s.categories.addCategoryGroup('Costs', budgetId);
  const interest = s.categories.addCategory(group, budgetId, 'Interest', '');
  return { adapter, s, budgetId, checking, savings, interest, account };
}

const line = (fields: Partial<SplitInput>, outflow: number): SplitInput => ({
  Memo: '',
  InflowConverted: m(0),
  OutflowConverted: m(outflow),
  InflowNative: m(0),
  OutflowNative: m(outflow),
  ...fields,
});

const addParent = (e: Env, outflow: number, accountId = e.checking) =>
  e.s.transactions.addTransaction(m(0), m(outflow), accountId, 0, e.budgetId, DATE, 'payment');

async function pay(e: Env, lines: SplitInput[], accountId = e.checking) {
  const total = lines.reduce((sum, l) => sum + Number(l.OutflowNative) - Number(l.InflowNative), 0);
  const id = await addParent(e, total / 1000, accountId);
  await e.s.splits.upsertSplits(id, lines);
  return id;
}

const linkedOf = (e: Env, loan: number): number => {
  const raw = e.s.accounts.getAccount(loan).Metadata;
  const metadata = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw ?? {});
  return metadata.linked_category_id;
};
const lines = (e: Env, id: number) =>
  e.s.splits
    .getSplits(id)
    .map((l) => [l.CategoryID ?? null, Number(l.OutflowNative) / 1000] as const);
const balance = (e: Env, account: number) =>
  Number(e.s.accounts.getAccount(account).BalanceNative) / 1000;
const row = (e: Env, categoryId: number) => {
  const found = e.s.monthlyBudgets
    .getMonthlyBudget(MONTH, e.budgetId)
    .find((r) => r.CategoryID === categoryId);
  return [Number(found?.Activity ?? 0) / 1000, Number(found?.Available ?? 0) / 1000];
};
const rta = (e: Env) => Number(e.s.monthlyBudgets.getReadyToAssign(e.budgetId, MONTH)) / 1000;
/** Every number the budget shows, to compare states. */
const numbers = (e: Env) => ({
  rows: e.s.monthlyBudgets
    .getMonthlyBudget(MONTH, e.budgetId)
    .map((r) => [r.CategoryID, r.Activity, r.Available]),
  rta: rta(e),
  balances: e.s.accounts.listAccounts(e.budgetId).map((a) => [a.ID, a.BalanceNative]),
});
const mirrors = (e: Env, id: number) =>
  e.adapter
    .prepare(
      `SELECT t.InflowNative AS inflow, c.Name AS category FROM transactions t
        JOIN categories c ON c.ID = t.CategoryID
        WHERE t.TransferID GLOB 'split_transfer_' || ? || '_*' ORDER BY t.ID`
    )
    .all(id)
    .map((r) => {
      const mirror = r as { inflow: number; category: string };
      return [Number(mirror.inflow) / 1000, mirror.category];
    });

describe('split lines that pay an on-budget loan', () => {
  let e: Env;
  beforeEach(async () => {
    e = await setup();
  });

  it.each(['Loan', 'Mortgage'])('counts the principal as spending (%s)', async (type) => {
    const loan = await e.account('Car Loan', type, -10_000);
    const linked = linkedOf(e, loan);
    e.s.monthlyBudgets.upsertMonthlyAssignment(linked, m(250), MONTH, e.budgetId);
    e.s.monthlyBudgets.upsertMonthlyAssignment(e.interest, m(50), MONTH, e.budgetId);
    const id = await pay(e, [
      line({ TransferAccountID: loan }, 250),
      line({ CategoryID: e.interest }, 50),
    ]);

    expect(balance(e, e.checking)).toBe(4700);
    expect(balance(e, loan)).toBe(-9750);
    expect(row(e, e.interest)).toEqual([-50, 0]);
    expect(row(e, linked)).toEqual([-250, 0]);
    expect(rta(e)).toBe(4700);
    expect(mirrors(e, id)).toEqual([[250, 'Transfers']]);
  });

  it('gives the same numbers as a non-split transfer of the same amount', async () => {
    const other = await setup();
    const loans = [];
    for (const env of [e, other]) {
      const loan = await env.account('Car Loan', 'Loan', -10_000);
      env.s.monthlyBudgets.upsertMonthlyAssignment(
        linkedOf(env, loan),
        m(250),
        MONTH,
        env.budgetId
      );
      loans.push(loan);
    }
    await pay(e, [line({ TransferAccountID: loans[0] }, 250)]);
    const transfers = other.s.categories
      .getAllCategories(other.budgetId)
      .find((c) => c.Name === 'Transfers')!.ID;
    const add = (inflow: number, outflow: number, account: number) =>
      other.s.transactions.addTransaction(
        m(inflow),
        m(outflow),
        account,
        transfers,
        other.budgetId,
        DATE,
        '',
        'tr-1'
      );
    await add(250, 0, loans[1]);
    await add(0, 250, other.checking);
    expect(numbers(e)).toEqual(numbers(other));
  });

  it('replaces another category and leaves off-budget loans, savings and inflows alone', async () => {
    const loan = await e.account('Car Loan', 'Loan', -1000);
    const tracked = await e.account('House', 'Mortgage', -1000, { onBudget: false });
    const id = await pay(e, [
      line({ TransferAccountID: loan, CategoryID: e.interest }, 100),
      line({ TransferAccountID: tracked, CategoryID: e.interest }, 100),
      line({ TransferAccountID: tracked }, 100),
      line({ TransferAccountID: e.savings, CategoryID: e.interest }, 100),
      {
        ...line({ TransferAccountID: loan, CategoryID: e.interest }, 0),
        InflowNative: m(30),
        InflowConverted: m(30),
      },
    ]);
    expect(lines(e, id)).toEqual([
      [linkedOf(e, loan), 100],
      [e.interest, 100],
      [null, 100],
      [null, 100],
      [null, 0],
    ]);
  });

  it('a payment from another loan or an off-budget account is a plain transfer', async () => {
    const loan = await e.account('Car Loan', 'Loan', -1000);
    const second = await e.account('Boat Loan', 'Loan', -1000);
    const tracked = await e.account('Broker', 'Investment', 500, { onBudget: false });
    for (const from of [second, tracked]) {
      const id = await pay(
        e,
        [line({ TransferAccountID: loan, CategoryID: e.interest }, 100)],
        from
      );
      expect(lines(e, id)).toEqual([[null, 100]]);
    }
  });

  it('caps the spending at the debt owed; lines to one loan share the cap', async () => {
    const loan = await e.account('Car Loan', 'Loan', -300);
    const linked = linkedOf(e, loan);
    const input = [
      line({ TransferAccountID: loan }, 200),
      line({ CategoryID: e.interest }, 50),
      line({ TransferAccountID: loan }, 150),
    ];
    const id = await pay(e, input);
    const expected = [
      [linked, 200],
      [e.interest, 50],
      [linked, 100],
      [null, 50],
    ];
    expect(lines(e, id)).toEqual(expected);
    expect(e.s.splits.getSplits(id).map((l) => l.OrderIndex)).toEqual([0, 1, 2, 3]);
    expect(mirrors(e, id)).toEqual([
      [200, 'Transfers'],
      [100, 'Transfers'],
      [50, 'Transfers'],
    ]);
    expect(balance(e, loan)).toBe(50);
    expect(row(e, linked)[0]).toBe(-300);

    // Saved again (this payment left out of the debt): nothing moves.
    const before = numbers(e);
    await e.s.splits.upsertSplits(id, e.s.splits.getSplits(id));
    expect(lines(e, id)).toEqual(expected);
    await e.s.splits.upsertSplits(id, input);
    expect(lines(e, id)).toEqual(expected);
    expect(numbers(e)).toEqual(before);
  });

  it.each([0, 40])('a loan with a balance of %i takes a plain transfer', async (opening) => {
    const loan = await e.account('Car Loan', 'Loan', opening);
    const id = await pay(e, [line({ TransferAccountID: loan }, 100)]);
    expect(lines(e, id)).toEqual([[null, 100]]);
    expect(balance(e, loan)).toBe(opening + 100);
  });

  it('creates a missing linked category, also when the link points at a deleted one', async () => {
    for (const metadata of ['{}', '{"linked_category_id":99999,"apr":5}']) {
      const loan = await e.account('Car Loan', 'Loan', -1000);
      e.adapter.prepare('UPDATE accounts SET Metadata = ? WHERE ID = ?').run(metadata, loan);
      const id = await pay(e, [line({ TransferAccountID: loan }, 100)]);
      const category = e.s.categories.getCategory(linkedOf(e, loan));
      expect(category.Name).toBe('Car Loan');
      expect(lines(e, id)).toEqual([[category.ID, 100]]);
    }
  });

  it('measures the debt in the loan currency', async () => {
    await e.s.currency.saveRate('USD', 'EUR', 0.5, DATE, e.budgetId);
    await e.s.currency.saveRate('EUR', 'USD', 2, DATE, e.budgetId);
    await e.s.currency.saveRate('EUR', 'USD', 2, '2026-03-01', e.budgetId);
    const loan = await e.account('Euro Loan', 'Loan', -80, { currency: 'EUR' });
    const linked = linkedOf(e, loan);
    // $200 is 100 EUR; 80 EUR are owed, so $160 is spending.
    const id = await pay(e, [line({ TransferAccountID: loan }, 200)]);
    expect(lines(e, id)).toEqual([
      [linked, 160],
      [null, 40],
    ]);
    expect(mirrors(e, id)).toEqual([
      [80, 'Transfers'],
      [20, 'Transfers'],
    ]);
    expect(balance(e, loan)).toBe(20);

    // An entered received amount is what counts: 160 EUR for $200, 80 owed.
    await e.s.splits.upsertSplits(id, [
      line(
        {
          TransferAccountID: loan,
          Mirror: {
            InflowNative: m(160),
            OutflowNative: m(0),
            InflowConverted: m(200),
            OutflowConverted: m(0),
          },
        },
        200
      ),
    ]);
    expect(lines(e, id)).toEqual([
      [linked, 100],
      [null, 100],
    ]);
    expect(balance(e, loan)).toBe(80);
  });

  it('reports the principal as spending in the linked category, once', async () => {
    const loan = await e.account('Car Loan', 'Loan', -10_000);
    await pay(e, [line({ TransferAccountID: loan }, 250), line({ CategoryID: e.interest }, 50)]);
    const spent = e.s.transactions
      .getAllTransactionsAnalytics(e.budgetId)
      .filter((r) => r.CategoryID === linkedOf(e, loan))
      .reduce((sum, r) => sum + Number(r.OutflowConverted) - Number(r.InflowConverted), 0);
    expect(spent).toBe(m(250));
  });

  it('a changed amount is measured against the debt again; the lines keep their order', async () => {
    const loan = await e.account('Car Loan', 'Loan', -300);
    const linked = linkedOf(e, loan);
    const id = await pay(e, [
      line({ TransferAccountID: loan }, 200),
      line({ CategoryID: e.interest }, 100),
    ]);
    await e.s.transactions.updateTransactionColumn(id, 'OutflowNative', m(600));
    expect(lines(e, id)).toEqual([
      [linked, 300],
      [null, 100],
      [e.interest, 200],
    ]);
    expect(balance(e, loan)).toBe(100);
    expect(mirrors(e, id)).toEqual([
      [300, 'Transfers'],
      [100, 'Transfers'],
    ]);
    await e.s.transactions.updateTransactionColumn(id, 'OutflowNative', m(300));
    expect(lines(e, id)).toEqual([
      [linked, 150],
      [linked, 50],
      [e.interest, 100],
    ]);
    expect(balance(e, loan)).toBe(-100);
    expect(row(e, linked)[0]).toBe(-200);
  });

  it('a move to an account that pays no loans drops the category, and back sets it', async () => {
    const loan = await e.account('Car Loan', 'Loan', -300);
    const tracked = await e.account('Broker', 'Investment', 500, { onBudget: false });
    const id = await pay(e, [line({ TransferAccountID: loan }, 100)]);
    await e.s.transactions.moveTransactionToNewAccount(id, tracked);
    expect(lines(e, id)).toEqual([[null, 100]]);
    await e.s.transactions.moveTransactionToNewAccount(id, e.checking);
    expect(lines(e, id)).toEqual([[linkedOf(e, loan), 100]]);
  });

  it('switching the target account, and the loan on or off budget', async () => {
    const loan = await e.account('Car Loan', 'Loan', -1000);
    const linked = linkedOf(e, loan);
    const start = numbers(e);
    const id = await pay(e, [line({ TransferAccountID: loan }, 100)]);
    const paid = numbers(e);
    await e.s.splits.upsertSplits(id, [
      line({ TransferAccountID: e.savings, CategoryID: linked }, 100),
    ]);
    expect(lines(e, id)).toEqual([[null, 100]]);
    expect(balance(e, loan)).toBe(-1000);
    await e.s.splits.upsertSplits(id, [line({ TransferAccountID: loan }, 100)]);
    expect(numbers(e)).toEqual(paid);

    const loanRow = e.s.accounts.getAccount(loan);
    const setOnBudget = (onBudget: boolean) =>
      e.s.accounts.updateAccount(loan, loanRow.Name, loanRow.Type, 'USD', undefined, onBudget);
    await setOnBudget(false);
    expect(row(e, linked)[0]).toBe(-100);
    await setOnBudget(true);
    expect(numbers(e)).toEqual(paid);

    await e.s.transactions.deleteTransaction(id);
    expect(numbers(e)).toEqual(start);
  });

  it('a restored payment keeps its lines and numbers', async () => {
    const loan = await e.account('Car Loan', 'Loan', -300);
    const id = await pay(e, [line({ TransferAccountID: loan }, 400)]);
    const before = [numbers(e), lines(e, id)];
    const snapshot = e.s.transactions.captureRestoreSnapshot([id]);
    await e.s.transactions.deleteTransaction(id);
    e.s.transactions.restoreTransactions(snapshot);
    expect([numbers(e), lines(e, id)]).toEqual(before);
  });

  it('calls of an older format keep the old result', async () => {
    const loan = await e.account('Car Loan', 'Loan', -300);
    const id = await addParent(e, 400);
    const input = [line({ TransferAccountID: loan, CategoryID: e.interest }, 400)];
    await runAtFormat(10, () => e.s.splits.upsertSplits(id, input));
    expect(lines(e, id)).toEqual([[null, 400]]);
    // Saved before the rule: an edit of the parent leaves it a transfer.
    await e.s.transactions.updateTransactionColumn(id, 'OutflowNative', m(200));
    expect(lines(e, id)).toEqual([[null, 200]]);
    // Saved again: spending.
    await e.s.splits.upsertSplits(id, [line({ TransferAccountID: loan }, 200)]);
    expect(lines(e, id)).toEqual([[linkedOf(e, loan), 200]]);
    // An older build's amount edit only scales the lines.
    await runAtFormat(6, () =>
      e.s.transactions.updateTransactionColumn(id, 'OutflowNative', m(500))
    );
    expect(lines(e, id)).toEqual([[linkedOf(e, loan), 500]]);
  });
});
