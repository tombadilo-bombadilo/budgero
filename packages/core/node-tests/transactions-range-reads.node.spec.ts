/**
 * Snapshot tests for the two register range reads (TransactionService ->
 * TransactionQueries): getTransactionsByAccountRange and
 * getTransactionsByCategoryAndRange. They pin the SQL output (columns,
 * split-line expansion, transfers, split mirrors, labels, foreign rows,
 * off-budget rows and ordering) before transactions/queries.ts is split.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeSqlJsAdapter, ServiceManager, asMilli, type DatabaseAdapter } from '../src';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('network disabled in this spec')))
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function fixture() {
  const adapter: DatabaseAdapter = await NodeSqlJsAdapter.create();
  const sm = new ServiceManager();
  await sm.initialize(adapter);
  const s = sm.getServices();
  const b = await s.budgets.createBudget({
    name: 'Ranges',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  await s.currency.saveRate('EUR', 'USD', 1.25, '2026-02-20', b);
  const income = s.categories.getCategoryByName('Income', b)!.ID;
  const group = s.categories.addCategoryGroup('Spend', b);
  const food = s.categories.addCategory(group, b, 'Food');
  const rent = s.categories.addCategory(group, b, 'Rent');
  const weekly = s.labels.addLabel(b, 'Weekly', '#00ff00');

  const checking = (await s.accounts.createAccount('Checking', b, 'checking', 'USD', asMilli(0)))
    .ID;
  const savings = (await s.accounts.createAccount('Savings', b, 'savings', 'USD', asMilli(0))).ID;
  const eur = (await s.accounts.createAccount('Euro', b, 'checking', 'EUR', asMilli(0))).ID;
  const tracking = (
    await s.accounts.createAccount('Brokerage', b, 'investment', 'USD', asMilli(0), {}, false)
  ).ID;

  const add = (
    inflow: number,
    outflow: number,
    account: number,
    category: number,
    date: string,
    memo: string,
    transferId = '',
    payee?: string,
    label?: number | null
  ) =>
    s.transactions.addTransaction(
      asMilli(inflow),
      asMilli(outflow),
      account,
      category,
      b,
      date,
      memo,
      transferId,
      payee,
      label
    );

  const ids: Record<string, number> = {};
  ids.salary = await add(3_000_000, 0, checking, income, '2026-01-30', 'Salary', '', 'Employer');
  ids.groceries = await add(
    0,
    100_000,
    checking,
    food,
    '2026-02-01',
    'Groceries',
    '',
    'Shop',
    weekly
  );
  ids.split = await add(0, 150_000, checking, food, '2026-02-10', 'Split', '', 'Mall');
  await s.splits.upsertSplits(ids.split, [
    {
      CategoryID: food,
      Memo: 'food part',
      Payee: 'Bakery',
      InflowConverted: asMilli(0),
      OutflowConverted: asMilli(100_000),
      InflowNative: asMilli(0),
      OutflowNative: asMilli(100_000),
      OrderIndex: 0,
    },
    {
      CategoryID: rent,
      Memo: '',
      InflowConverted: asMilli(0),
      OutflowConverted: asMilli(30_000),
      InflowNative: asMilli(0),
      OutflowNative: asMilli(30_000),
      OrderIndex: 1,
    },
    {
      TransferAccountID: savings,
      Memo: 'to savings',
      InflowConverted: asMilli(0),
      OutflowConverted: asMilli(20_000),
      InflowNative: asMilli(0),
      OutflowNative: asMilli(20_000),
      OrderIndex: 2,
    },
  ]);
  ids.offBudget = await add(0, 5_000, tracking, food, '2026-02-12', 'Fee');
  ids.transferOut = await add(0, 200_000, checking, 0, '2026-02-15', 'To savings', 'chk-sav');
  ids.transferIn = await add(200_000, 0, savings, 0, '2026-02-15', 'To savings', 'chk-sav');
  ids.euro = await add(0, 40_000, eur, food, '2026-02-20', 'Paris', '', 'Cafe');
  ids.rentPaid = await add(0, 900_000, checking, rent, '2026-03-02', 'Rent');
  // Same date as the transfer, higher ID: pins the ID tie-break.
  ids.coffee = await add(0, 3_000, checking, food, '2026-02-15', 'Coffee');
  return { s, b, food, rent, checking, savings, eur, tracking, ids };
}

describe('getTransactionsByAccountRange', () => {
  it('returns the register rows inside the range, newest first', async () => {
    const { s, checking } = await fixture();
    const rows = s.transactions.getTransactionsByAccountRange(checking, '2026-02-01', '2026-02-28');
    expect(rows).toMatchInlineSnapshot(`
      [
        {
          "AccountOnBudget": 1,
          "Category": "Food",
          "CategoryID": 14,
          "Cleared": 0,
          "Date": "2026-02-15",
          "ExchangeRate": null,
          "ExchangeRateOverride": 0,
          "ID": 10,
          "InflowConverted": 0,
          "InflowNative": 0,
          "Label": null,
          "LabelColor": null,
          "LabelID": null,
          "Memo": "Coffee",
          "OutflowConverted": 3000,
          "OutflowNative": 3000,
          "Payee": null,
          "Reconciled": 0,
          "RunningBalanceConverted": 2547000,
          "RunningBalanceNative": 2547000,
          "SplitPayees": null,
          "Time": null,
          "TransferAccountName": null,
          "TransferAccountOnBudget": null,
          "TransferID": null,
        },
        {
          "AccountOnBudget": 1,
          "Category": "Transfers",
          "CategoryID": 3,
          "Cleared": 0,
          "Date": "2026-02-15",
          "ExchangeRate": null,
          "ExchangeRateOverride": 0,
          "ID": 6,
          "InflowConverted": 0,
          "InflowNative": 0,
          "Label": null,
          "LabelColor": null,
          "LabelID": null,
          "Memo": "To savings",
          "OutflowConverted": 200000,
          "OutflowNative": 200000,
          "Payee": null,
          "Reconciled": 0,
          "RunningBalanceConverted": 2550000,
          "RunningBalanceNative": 2550000,
          "SplitPayees": null,
          "Time": null,
          "TransferAccountName": "Savings",
          "TransferAccountOnBudget": 1,
          "TransferID": "chk-sav",
        },
        {
          "AccountOnBudget": 1,
          "Category": "Split",
          "CategoryID": 14,
          "Cleared": 0,
          "Date": "2026-02-10",
          "ExchangeRate": null,
          "ExchangeRateOverride": 0,
          "ID": 3,
          "InflowConverted": 0,
          "InflowNative": 0,
          "Label": null,
          "LabelColor": null,
          "LabelID": null,
          "Memo": "Split",
          "OutflowConverted": 150000,
          "OutflowNative": 150000,
          "Payee": "Mall",
          "Reconciled": 0,
          "RunningBalanceConverted": 2750000,
          "RunningBalanceNative": 2750000,
          "SplitPayees": null,
          "Time": null,
          "TransferAccountName": null,
          "TransferAccountOnBudget": null,
          "TransferID": null,
        },
        {
          "AccountOnBudget": 1,
          "Category": "Food",
          "CategoryID": 14,
          "Cleared": 0,
          "Date": "2026-02-01",
          "ExchangeRate": null,
          "ExchangeRateOverride": 0,
          "ID": 2,
          "InflowConverted": 0,
          "InflowNative": 0,
          "Label": "Weekly",
          "LabelColor": "#00FF00",
          "LabelID": 1,
          "Memo": "Groceries",
          "OutflowConverted": 100000,
          "OutflowNative": 100000,
          "Payee": "Shop",
          "Reconciled": 0,
          "RunningBalanceConverted": 2900000,
          "RunningBalanceNative": 2900000,
          "SplitPayees": null,
          "Time": null,
          "TransferAccountName": null,
          "TransferAccountOnBudget": null,
          "TransferID": null,
        },
      ]
    `);
  });

  it('treats a missing bound as open', async () => {
    const { s, checking, savings, ids } = await fixture();
    const id = (rows: { ID: number }[]) => rows.map((r) => r.ID);
    expect(
      id(s.transactions.getTransactionsByAccountRange(checking, undefined, '2026-02-01'))
    ).toEqual([ids.groceries, ids.salary]);
    expect(id(s.transactions.getTransactionsByAccountRange(checking, '2026-02-15'))).toEqual([
      ids.rentPaid,
      ids.coffee,
      ids.transferOut,
    ]);
    expect(id(s.transactions.getTransactionsByAccountRange(checking))).toEqual([
      ids.rentPaid,
      ids.coffee,
      ids.transferOut,
      ids.split,
      ids.groceries,
      ids.salary,
    ]);
    // The split's transfer line shows up in savings as a mirror row.
    expect(
      s.transactions
        .getTransactionsByAccountRange(savings)
        .map((r) => [r.Date, r.InflowNative, r.TransferAccountName, r.Memo])
    ).toMatchInlineSnapshot(`
      [
        [
          "2026-02-15",
          200000,
          "Checking",
          "To savings",
        ],
        [
          "2026-02-10",
          20000,
          "Checking",
          "to savings",
        ],
      ]
    `);
  });
});

describe('getTransactionsByCategoryAndRange', () => {
  it('expands split lines and includes every account by default', async () => {
    const { s, b, food } = await fixture();
    const rows = s.transactions.getTransactionsByCategoryAndRange(
      b,
      food,
      '2026-02-01',
      '2026-02-28'
    );
    // characterization: looks wrong, see report. Unlike
    // getTransactionsByCategoryAndMonth (on-budget accounts only), the range
    // read also returns the off-budget Brokerage row (ID 5).
    expect(rows).toMatchInlineSnapshot(`
      [
        {
          "Account": "Euro",
          "AccountID": 3,
          "Category": "Food",
          "CategoryID": 14,
          "Date": "2026-02-20",
          "ExchangeRate": 1.25,
          "ExchangeRateOverride": 0,
          "ID": 8,
          "InflowConverted": 0,
          "Label": null,
          "LabelColor": null,
          "LabelID": null,
          "Memo": "Paris",
          "OutflowConverted": 50000,
          "Payee": "Cafe",
          "RunningBalanceConverted": -50000,
        },
        {
          "Account": "Checking",
          "AccountID": 1,
          "Category": "Food",
          "CategoryID": 14,
          "Date": "2026-02-15",
          "ExchangeRate": null,
          "ExchangeRateOverride": 0,
          "ID": 10,
          "InflowConverted": 0,
          "Label": null,
          "LabelColor": null,
          "LabelID": null,
          "Memo": "Coffee",
          "OutflowConverted": 3000,
          "Payee": null,
          "RunningBalanceConverted": 2547000,
        },
        {
          "Account": "Brokerage",
          "AccountID": 4,
          "Category": "Food",
          "CategoryID": 14,
          "Date": "2026-02-12",
          "ExchangeRate": null,
          "ExchangeRateOverride": 0,
          "ID": 5,
          "InflowConverted": 0,
          "Label": null,
          "LabelColor": null,
          "LabelID": null,
          "Memo": "Fee",
          "OutflowConverted": 5000,
          "Payee": null,
          "RunningBalanceConverted": -5000,
        },
        {
          "Account": "Checking",
          "AccountID": 1,
          "Category": "Food",
          "CategoryID": 14,
          "Date": "2026-02-10",
          "ExchangeRate": null,
          "ExchangeRateOverride": 0,
          "ID": 3,
          "InflowConverted": 0,
          "Label": null,
          "LabelColor": null,
          "LabelID": null,
          "Memo": "food part",
          "OutflowConverted": 100000,
          "Payee": "Bakery",
          "RunningBalanceConverted": null,
        },
        {
          "Account": "Checking",
          "AccountID": 1,
          "Category": "Food",
          "CategoryID": 14,
          "Date": "2026-02-01",
          "ExchangeRate": null,
          "ExchangeRateOverride": 0,
          "ID": 2,
          "InflowConverted": 0,
          "Label": "Weekly",
          "LabelColor": "#00FF00",
          "LabelID": 1,
          "Memo": "Groceries",
          "OutflowConverted": 100000,
          "Payee": "Shop",
          "RunningBalanceConverted": 2900000,
        },
      ]
    `);
  });

  it('narrows to the given accounts', async () => {
    const { s, b, food, rent, eur, checking, ids } = await fixture();
    const idsOf = (rows: { ID: number }[]) => rows.map((r) => r.ID);
    expect(
      idsOf(
        s.transactions.getTransactionsByCategoryAndRange(b, food, '2026-02-01', '2026-02-28', [eur])
      )
    ).toEqual([ids.euro]);
    expect(
      idsOf(
        s.transactions.getTransactionsByCategoryAndRange(b, rent, '2026-01-01', '2026-03-31', [
          checking,
        ])
      )
    ).toEqual([ids.rentPaid, ids.split]);
    // An empty list means no account filter.
    expect(
      idsOf(
        s.transactions.getTransactionsByCategoryAndRange(b, rent, '2026-01-01', '2026-03-31', [])
      )
    ).toEqual([ids.rentPaid, ids.split]);
  });

  it('a null category returns rows without a category', async () => {
    const { s, b } = await fixture();
    const rows = s.transactions.getTransactionsByCategoryAndRange(
      b,
      null,
      '2026-01-01',
      '2026-03-31'
    );
    // characterization: looks wrong, see report. The only row is the split's
    // transfer line to Savings (an on-budget transfer), listed as
    // "Uncategorized" activity; whole transfers carry the Transfers category.
    expect(
      rows.map((r) => [
        r.ID,
        r.Date,
        r.Account,
        r.Category,
        r.CategoryID,
        r.InflowConverted,
        r.OutflowConverted,
      ])
    ).toMatchInlineSnapshot(`
      [
        [
          3,
          "2026-02-10",
          "Checking",
          "Uncategorized",
          null,
          0,
          20000,
        ],
      ]
    `);
  });
});
