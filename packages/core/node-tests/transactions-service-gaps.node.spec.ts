/**
 * Characterization tests for TransactionService paths that had no coverage
 * before the transactions/index.ts split: lazy creation of a debt account's
 * linked category, transfer partner sync with a manual rate on the partner
 * leg, pinned-rate received legs, batch edits that move accounts and set
 * payees, and the register range reads.
 *
 * All rates are stored locally (saveRate / addTransaction overrides) and fetch
 * is stubbed to fail, so nothing reaches the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NodeSqlJsAdapter,
  ServiceManager,
  asMilli,
  type DatabaseAdapter,
  type Services,
} from '../src';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('network disabled in this spec')))
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function setup(name = 'Gaps') {
  const adapter: DatabaseAdapter = await NodeSqlJsAdapter.create();
  const sm = new ServiceManager();
  await sm.initialize(adapter);
  const s: Services = sm.getServices();
  const budgetId = await s.budgets.createBudget({
    name,
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  const transfers = s.categories.getCategoryByName('Transfers', budgetId)!.ID;
  const income = s.categories.getCategoryByName('Income', budgetId)!.ID;
  return { adapter, s, budgetId, transfers, income };
}

const metadataOf = (s: Services, accountId: number) => {
  const raw = s.accounts.getAccount(accountId).Metadata;
  return (typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw ?? {})) as Record<
    string,
    unknown
  >;
};

function amounts(s: Services, id: number) {
  const t = s.transactions.getTransactionByID(id);
  return {
    inNative: t.InflowNative,
    outNative: t.OutflowNative,
    inConv: t.InflowConverted,
    outConv: t.OutflowConverted,
    rate: t.ExchangeRate,
    override: Boolean(t.ExchangeRateOverride),
  };
}

function balances(s: Services, accountId: number) {
  const a = s.accounts.getAccount(accountId);
  return { native: a.BalanceNative, converted: a.BalanceConverted };
}

describe('debt payment to a debt account without a linked category', () => {
  async function loanWithoutLinkedCategory() {
    const env = await setup('Debt');
    const { adapter, s, budgetId, income } = env;
    const checking = await s.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    await s.transactions.addTransaction(
      asMilli(1_000_000),
      asMilli(0),
      checking.ID,
      income,
      budgetId,
      '2026-01-02',
      'Pay'
    );
    const loan = await s.accounts.createAccount('Car Loan', budgetId, 'loan', 'USD', asMilli(0), {
      liability: true,
      debt_total: 600_000,
      paid_so_far: 0,
    });
    const created = metadataOf(s, loan.ID).linked_category_id as number;
    expect(created).toBeGreaterThan(0);
    // Legacy debt accounts carry no linked category in their Metadata.
    adapter
      .prepare(
        `UPDATE accounts SET Metadata = json_remove(Metadata, '$.linked_category_id') WHERE ID = ?`
      )
      .run(loan.ID);
    expect(metadataOf(s, loan.ID).linked_category_id).toBeUndefined();
    return { ...env, checking, loan, created };
  }

  it('creates the category when the source leg is added after the debt leg (with overpayment split)', async () => {
    const { s, budgetId, transfers, checking, loan, created } = await loanWithoutLinkedCategory();
    const categoriesBefore = s.categories.getAllCategories(budgetId).length;

    await s.transactions.addTransaction(
      asMilli(700_000),
      asMilli(0),
      loan.ID,
      0,
      budgetId,
      '2026-01-05',
      'Payment in',
      'loan-pay'
    );
    // The debt leg alone finds no partner yet: nothing is created.
    expect(s.categories.getAllCategories(budgetId).length).toBe(categoriesBefore);

    const source = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(700_000),
      checking.ID,
      0,
      budgetId,
      '2026-01-05',
      'Payment out',
      'loan-pay'
    );

    const linked = metadataOf(s, loan.ID).linked_category_id as number;
    expect(linked).toBeGreaterThan(0);
    expect(linked).not.toBe(created);
    expect(metadataOf(s, loan.ID)).toMatchObject({
      liability: true,
      debt_total: 600_000,
      paid_so_far: 0,
      linked_category_id: linked,
    });
    const category = s.categories.getCategory(linked);
    expect(category.Name).toBe('Car Loan');
    expect(s.categories.getAllCategories(budgetId).length).toBe(categoriesBefore + 1);

    // 600 of the 700 pays the debt (linked category), 100 is an overpayment (Transfers).
    const lines = s.splits
      .getSplits(source)
      .map((l) => ({ category: l.CategoryID, out: l.OutflowNative, outConv: l.OutflowConverted }))
      .sort((a, b) => b.out! - a.out!);
    expect(lines).toEqual([
      { category: linked, out: 600_000, outConv: 600_000 },
      { category: transfers, out: 100_000, outConv: 100_000 },
    ]);
    expect(balances(s, checking.ID)).toEqual({ native: 300_000, converted: 300_000 });
    expect(balances(s, loan.ID)).toEqual({ native: 100_000, converted: 100_000 });
  });

  it('creates the category when the debt leg is added after the source leg', async () => {
    const { s, budgetId, transfers, checking, loan } = await loanWithoutLinkedCategory();

    const source = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(200_000),
      checking.ID,
      0,
      budgetId,
      '2026-01-05',
      'Payment out',
      'loan-pay-2'
    );
    const dest = await s.transactions.addTransaction(
      asMilli(200_000),
      asMilli(0),
      loan.ID,
      0,
      budgetId,
      '2026-01-05',
      'Payment in',
      'loan-pay-2'
    );

    const linked = metadataOf(s, loan.ID).linked_category_id as number;
    expect(linked).toBeGreaterThan(0);
    expect(s.categories.getCategory(linked).Name).toBe('Car Loan');
    // The source leg is moved onto the new linked category, the debt leg keeps Transfers.
    expect(s.transactions.getTransactionByID(source).CategoryID).toBe(linked);
    expect(s.transactions.getTransactionByID(dest).CategoryID).toBe(transfers);
    expect(s.splits.getSplits(source)).toEqual([]);
    expect(balances(s, checking.ID)).toEqual({ native: 800_000, converted: 800_000 });
    expect(balances(s, loan.ID)).toEqual({ native: -400_000, converted: -400_000 });

    // A second payment reuses the stored category instead of creating another one.
    const count = s.categories.getAllCategories(budgetId).length;
    await s.transactions.addTransaction(
      asMilli(0),
      asMilli(50_000),
      checking.ID,
      0,
      budgetId,
      '2026-01-06',
      'Payment out',
      'loan-pay-3'
    );
    await s.transactions.addTransaction(
      asMilli(50_000),
      asMilli(0),
      loan.ID,
      0,
      budgetId,
      '2026-01-06',
      'Payment in',
      'loan-pay-3'
    );
    expect(s.categories.getAllCategories(budgetId).length).toBe(count);
    expect(metadataOf(s, loan.ID).linked_category_id).toBe(linked);
  });
});

describe('transfer partner sync with rates', () => {
  it('editing a same-currency EUR transfer keeps the partner leg manual rate', async () => {
    const { s, budgetId, transfers } = await setup('Partner rate');
    const date = '2026-03-10';
    await s.currency.saveRate('EUR', 'USD', 1.1, date, budgetId);
    const a = await s.accounts.createAccount('EUR A', budgetId, 'checking', 'EUR', asMilli(0));
    const b = await s.accounts.createAccount('EUR B', budgetId, 'checking', 'EUR', asMilli(0));

    const sent = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(100_000),
      a.ID,
      transfers,
      budgetId,
      date,
      'Move',
      'eur-eur'
    );
    const received = await s.transactions.addTransaction(
      asMilli(100_000),
      asMilli(0),
      b.ID,
      transfers,
      budgetId,
      date,
      'Move',
      'eur-eur',
      undefined,
      null,
      1.2
    );
    expect(amounts(s, sent)).toEqual({
      inNative: 0,
      outNative: 100_000,
      inConv: 0,
      outConv: 110_000,
      rate: 1.1,
      override: false,
    });
    expect(amounts(s, received)).toEqual({
      inNative: 100_000,
      outNative: 0,
      inConv: 120_000,
      outConv: 0,
      rate: 1.2,
      override: true,
    });

    await s.transactions.updateTransaction(
      sent,
      asMilli(0),
      asMilli(50_000),
      a.ID,
      transfers,
      date,
      'Move'
    );

    expect(amounts(s, sent)).toEqual({
      inNative: 0,
      outNative: 50_000,
      inConv: 0,
      outConv: 55_000,
      rate: 1.1,
      override: false,
    });
    // characterization: looks wrong, see report. The partner mirrors the sent
    // leg's budget amount (55.00 USD) and divides it by its own manual rate, so
    // a same-currency EUR -> EUR transfer ends with 50.00 EUR sent but 45.833
    // EUR received.
    expect(amounts(s, received)).toEqual({
      inNative: 45_833,
      outNative: 0,
      inConv: 55_000,
      outConv: 0,
      rate: 1.2,
      override: true,
    });
    expect(balances(s, a.ID)).toEqual({ native: -50_000, converted: -55_000 });
    expect(balances(s, b.ID)).toEqual({ native: 45_833, converted: 55_000 });
  });

  it('a cross-currency sent leg edit scales a received leg with a pinned rate', async () => {
    const { s, budgetId, transfers } = await setup('Pinned received');
    const date = '2026-03-10';
    await s.currency.saveRate('RSD', 'USD', 0.01, date, budgetId);
    await s.currency.saveRate('EUR', 'USD', 1.25, date, budgetId);
    const rsd = await s.accounts.createAccount('RSD', budgetId, 'checking', 'RSD', asMilli(0));
    const eur = await s.accounts.createAccount('EUR', budgetId, 'checking', 'EUR', asMilli(0));

    const sent = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(23_400_000),
      rsd.ID,
      transfers,
      budgetId,
      date,
      'Out',
      'rsd-eur'
    );
    const received = await s.transactions.addTransaction(
      asMilli(200_000),
      asMilli(0),
      eur.ID,
      transfers,
      budgetId,
      date,
      'In',
      'rsd-eur',
      undefined,
      null,
      1.3
    );

    await s.transactions.updateTransaction(
      sent,
      asMilli(0),
      asMilli(35_100_000),
      rsd.ID,
      transfers,
      date,
      'Out'
    );

    expect(amounts(s, sent)).toEqual({
      inNative: 0,
      outNative: 35_100_000,
      inConv: 0,
      outConv: 351_000,
      rate: 0.01,
      override: false,
    });
    // 200 EUR * 35.1M / 23.4M = 300 EUR, valued at the leg's own 1.3 rate.
    expect(amounts(s, received)).toEqual({
      inNative: 300_000,
      outNative: 0,
      inConv: 390_000,
      outConv: 0,
      rate: 1.3,
      override: true,
    });
    expect(balances(s, eur.ID)).toEqual({ native: 300_000, converted: 390_000 });
  });
});

describe('editTransactions batch edits', () => {
  it('moves rows across currencies and sets payees in one step', async () => {
    const { s, budgetId, income } = await setup('Batch');
    const date = '2026-04-01';
    await s.currency.saveRate('EUR', 'USD', 1.25, date, budgetId);
    await s.currency.saveRate('USD', 'EUR', 0.8, date, budgetId);
    const usd = await s.accounts.createAccount('USD', budgetId, 'checking', 'USD', asMilli(0));
    const eur = await s.accounts.createAccount('EUR', budgetId, 'checking', 'EUR', asMilli(0));
    const group = s.categories.addCategoryGroup('Spend', budgetId);
    const food = s.categories.addCategory(group, budgetId, 'Food');

    const salary = await s.transactions.addTransaction(
      asMilli(500_000),
      asMilli(0),
      usd.ID,
      income,
      budgetId,
      '2026-03-31',
      'Salary'
    );
    const groceries = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(100_000),
      usd.ID,
      food,
      budgetId,
      date,
      'Groceries',
      '',
      'Shop'
    );
    const cafe = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(20_000),
      usd.ID,
      food,
      budgetId,
      date,
      'Cafe',
      '',
      'Old cafe'
    );
    s.transactions.setTransactionsCleared([groceries], true);

    await s.transactions.editTransactions([
      { id: groceries, accountId: eur.ID, payee: '  Market  ' },
      { id: cafe, payee: '' },
    ]);

    const moved = s.transactions.getTransactionByID(groceries);
    expect(moved.AccountID).toBe(eur.ID);
    expect(moved.Payee).toBe('Market');
    expect(moved.CategoryID).toBe(food);
    expect(Boolean(moved.Cleared)).toBe(true);
    expect(amounts(s, groceries)).toMatchObject({
      inNative: 0,
      outNative: 80_000,
      inConv: 0,
      outConv: 100_000,
    });
    expect(moved.RunningBalanceNative).toBe(-80_000);
    expect(moved.RunningBalanceConverted).toBe(-100_000);
    expect(s.transactions.getTransactionByID(cafe).Payee ?? null).toBeNull();
    expect(s.transactions.getTransactionByID(cafe).AccountID).toBe(usd.ID);

    expect(balances(s, usd.ID)).toEqual({ native: 480_000, converted: 480_000 });
    expect(balances(s, eur.ID)).toEqual({ native: -80_000, converted: -100_000 });
    expect(
      s.transactions
        .getTransactionsByAccount(usd.ID)
        .map((t) => t.ID)
        .sort()
    ).toEqual([salary, cafe].sort());
  });

  it('moving one leg of a transfer into a foreign account pins both legs and clears payees', async () => {
    const { s, budgetId } = await setup('Batch transfer');
    const date = '2026-04-01';
    await s.currency.saveRate('EUR', 'USD', 1.25, date, budgetId);
    await s.currency.saveRate('USD', 'EUR', 0.8, date, budgetId);
    const checking = await s.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    const savings = await s.accounts.createAccount(
      'Savings',
      budgetId,
      'savings',
      'USD',
      asMilli(0)
    );
    const eur = await s.accounts.createAccount('EUR', budgetId, 'checking', 'EUR', asMilli(0));
    const out = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(100_000),
      checking.ID,
      0,
      budgetId,
      date,
      'Save',
      'save-1'
    );
    const inn = await s.transactions.addTransaction(
      asMilli(100_000),
      asMilli(0),
      savings.ID,
      0,
      budgetId,
      date,
      'Save',
      'save-1'
    );

    await s.transactions.editTransactions([{ id: out, accountId: eur.ID, payee: 'Someone' }]);

    expect(amounts(s, out)).toMatchObject({ outNative: 80_000, outConv: 100_000 });
    // The partner keeps its amount; both legs are pinned as a hand-set rate pair.
    expect(amounts(s, inn)).toMatchObject({ inNative: 100_000, inConv: 100_000 });
    expect(Number(s.transactions.getTransactionByID(out).TransferRateOverride)).toBe(1);
    expect(Number(s.transactions.getTransactionByID(inn).TransferRateOverride)).toBe(1);
    // A transfer inside the budget keeps no payee on either leg.
    expect(s.transactions.getTransactionByID(out).Payee ?? null).toBeNull();
    expect(s.transactions.getTransactionByID(inn).Payee ?? null).toBeNull();
    expect(balances(s, checking.ID)).toEqual({ native: 0, converted: 0 });
    expect(balances(s, eur.ID)).toEqual({ native: -80_000, converted: -100_000 });
    expect(balances(s, savings.ID)).toEqual({ native: 100_000, converted: 100_000 });
  });
});

describe('split save with a new total and its exactAmount undo', () => {
  it('scales the parent at its pinned rate, then puts the stored amounts back verbatim', async () => {
    const { s, budgetId } = await setup('Split save');
    const date = '2026-05-04';
    await s.currency.saveRate('EUR', 'USD', 1.25, date, budgetId);
    const eur = await s.accounts.createAccount('EUR', budgetId, 'checking', 'EUR', asMilli(0));
    const group = s.categories.addCategoryGroup('Spend', budgetId);
    const food = s.categories.addCategory(group, budgetId, 'Food');
    const rent = s.categories.addCategory(group, budgetId, 'Rent');
    const id = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(100_000),
      eur.ID,
      food,
      budgetId,
      date,
      'Shop',
      '',
      undefined,
      null,
      1.3
    );
    const before = amounts(s, id);
    expect(before).toEqual({
      inNative: 0,
      outNative: 100_000,
      inConv: 0,
      outConv: 130_000,
      rate: 1.3,
      override: true,
    });

    const line = (category: number, native: number, converted: number, order: number) => ({
      CategoryID: category,
      Memo: '',
      InflowNative: asMilli(0),
      OutflowNative: asMilli(native),
      InflowConverted: asMilli(0),
      OutflowConverted: asMilli(converted),
      OrderIndex: order,
    });
    await s.transactions.saveSplitTransaction(id, {
      amount: { inflow: asMilli(0), outflow: asMilli(120_000), currency: 'native' },
      splits: [line(food, 70_000, 91_000), line(rent, 50_000, 65_000, 1)].map((l, i) => ({
        ...l,
        OrderIndex: i,
      })),
    });
    // characterization: looks wrong, see report. A new total from the split
    // editor goes through the amount-edit path, which drops the row's manual
    // 1.3 rate and re-values the parent at the 1.25 market rate; the lines'
    // budget amounts (sent at 1.3) are re-valued at 1.25 too.
    expect(amounts(s, id)).toEqual({
      inNative: 0,
      outNative: 120_000,
      inConv: 0,
      outConv: 150_000,
      rate: 1.25,
      override: false,
    });
    expect(
      s.splits.getSplits(id).map((l) => [l.CategoryID, l.OutflowNative, l.OutflowConverted])
    ).toEqual([
      [food, 70_000, 87_500],
      [rent, 50_000, 62_500],
    ]);
    expect(balances(s, eur.ID)).toEqual({ native: -120_000, converted: -150_000 });

    await s.transactions.saveSplitTransaction(id, {
      exactAmount: {
        InflowNative: asMilli(0),
        OutflowNative: asMilli(100_000),
        InflowConverted: asMilli(0),
        OutflowConverted: asMilli(130_000),
        ExchangeRate: 1.3,
        ExchangeRateOverride: true,
      },
      splits: [],
    });
    expect(amounts(s, id)).toEqual(before);
    expect(s.splits.getSplits(id)).toEqual([]);
    expect(balances(s, eur.ID)).toEqual({ native: -100_000, converted: -130_000 });
    const row = s.transactions.getTransactionByID(id);
    expect([row.RunningBalanceNative, row.RunningBalanceConverted]).toEqual([-100_000, -130_000]);
  });

  it('refuses to split a transfer leg', async () => {
    const { s, budgetId, transfers } = await setup('Split transfer');
    const a = await s.accounts.createAccount('A', budgetId, 'checking', 'USD', asMilli(0));
    const b = await s.accounts.createAccount('B', budgetId, 'checking', 'USD', asMilli(0));
    const out = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(10_000),
      a.ID,
      transfers,
      budgetId,
      '2026-05-04',
      'T',
      'split-t'
    );
    await s.transactions.addTransaction(
      asMilli(10_000),
      asMilli(0),
      b.ID,
      transfers,
      budgetId,
      '2026-05-04',
      'T',
      'split-t'
    );
    await expect(
      s.transactions.saveSplitTransaction(out, {
        amount: { inflow: asMilli(0), outflow: asMilli(20_000), currency: 'native' },
        splits: [],
      })
    ).rejects.toThrow('Transfer transactions cannot be split.');
    expect(amounts(s, out)).toMatchObject({ outNative: 10_000, outConv: 10_000 });
  });
});

describe('legacy rows with NULL native amounts', () => {
  async function legacy() {
    const env = await setup('Legacy');
    const { adapter, s, budgetId } = env;
    const date = '2026-06-01';
    await s.currency.saveRate('EUR', 'USD', 1.25, date, budgetId);
    await s.currency.saveRate('USD', 'EUR', 0.8, date, budgetId);
    const usd = await s.accounts.createAccount('USD', budgetId, 'checking', 'USD', asMilli(0));
    const usd2 = await s.accounts.createAccount('USD 2', budgetId, 'savings', 'USD', asMilli(0));
    const eur = await s.accounts.createAccount('EUR', budgetId, 'checking', 'EUR', asMilli(0));
    const nullNatives = (...ids: number[]) => {
      for (const id of ids) {
        adapter
          .prepare('UPDATE transactions SET InflowNative = NULL, OutflowNative = NULL WHERE ID = ?')
          .run(id);
      }
    };
    return { ...env, date, usd, usd2, eur, nullNatives };
  }

  it('moving a foreign legacy row into a budget-currency account back-calculates its natives', async () => {
    const { s, budgetId, date, usd, eur, nullNatives } = await legacy();
    const group = s.categories.addCategoryGroup('Spend', budgetId);
    const food = s.categories.addCategory(group, budgetId, 'Food');
    const id = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(40_000),
      eur.ID,
      food,
      budgetId,
      date,
      'Legacy'
    );
    nullNatives(id);
    expect(amounts(s, id)).toMatchObject({ outNative: null, outConv: 50_000 });

    await s.transactions.moveTransactionToNewAccount(id, usd.ID);

    expect(amounts(s, id)).toMatchObject({
      inNative: 0,
      outNative: 50_000,
      inConv: 0,
      outConv: 50_000,
    });
    expect(balances(s, usd.ID)).toEqual({ native: -50_000, converted: -50_000 });
    // characterization: looks wrong, see report. The old account's balance is
    // reduced by the converted amount (50.00) used as the native fallback, not
    // by the 40.00 EUR the row really was, so EUR ends at +10.00 EUR.
    expect(balances(s, eur.ID)).toEqual({ native: -40_000 + 50_000, converted: 0 });
  });

  it('a same-currency move into a budget-currency account keeps NULL natives and moves the balance', async () => {
    const { s, budgetId, date, usd, usd2, nullNatives } = await legacy();
    const income = s.categories.getCategoryByName('Income', budgetId)!.ID;
    const id = await s.transactions.addTransaction(
      asMilli(70_000),
      asMilli(0),
      usd.ID,
      income,
      budgetId,
      date,
      'Legacy income'
    );
    nullNatives(id);

    await s.transactions.moveTransactionToNewAccount(id, usd2.ID);

    // Only the account changes: the computed natives are not written.
    expect(amounts(s, id)).toMatchObject({ inNative: null, outNative: null, inConv: 70_000 });
    expect(balances(s, usd.ID)).toEqual({ native: 0, converted: 0 });
    expect(balances(s, usd2.ID)).toEqual({ native: 70_000, converted: 70_000 });
  });

  it('deleting a legacy transfer leg removes both legs and restores both balances', async () => {
    const { s, budgetId, date, usd, usd2, nullNatives, transfers } = await legacy();
    const out = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(30_000),
      usd.ID,
      transfers,
      budgetId,
      date,
      'Legacy transfer',
      'legacy-t'
    );
    const inn = await s.transactions.addTransaction(
      asMilli(30_000),
      asMilli(0),
      usd2.ID,
      transfers,
      budgetId,
      date,
      'Legacy transfer',
      'legacy-t'
    );
    nullNatives(out, inn);
    expect(balances(s, usd.ID)).toEqual({ native: -30_000, converted: -30_000 });

    s.transactions.deleteTransaction(inn);

    expect(s.transactions.getTransactionsByAccount(usd.ID)).toEqual([]);
    expect(s.transactions.getTransactionsByAccount(usd2.ID)).toEqual([]);
    expect(balances(s, usd.ID)).toEqual({ native: 0, converted: 0 });
    expect(balances(s, usd2.ID)).toEqual({ native: 0, converted: 0 });
  });
});

describe('updatePushedTransaction validation', () => {
  it('rejects bad input with a fixed message and leaves the row unchanged', async () => {
    const { s, budgetId, transfers } = await setup('Pushed');
    const other = await s.budgets.createBudget({
      name: 'Other',
      display_currency: 'USD',
      badge_icon: 'dollar',
      number_format: '123,456.78',
      create_default_categories: true,
    });
    const foreignCategory = s.categories.getCategoryByName('Income', other)!.ID;
    const foreignAccount = (
      await s.accounts.createAccount('Elsewhere', other, 'checking', 'USD', asMilli(0))
    ).ID;
    const usd = await s.accounts.createAccount('USD', budgetId, 'checking', 'USD', asMilli(0));
    const gbp = await s.accounts.createAccount('GBP', budgetId, 'checking', 'GBP', asMilli(0));
    const b2 = await s.accounts.createAccount('B2', budgetId, 'checking', 'USD', asMilli(0));
    const group = s.categories.addCategoryGroup('Spend', budgetId);
    const food = s.categories.addCategory(group, budgetId, 'Food');
    const id = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(12_000),
      usd.ID,
      food,
      budgetId,
      '2026-07-01',
      'Lunch'
    );
    const leg = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(1_000),
      usd.ID,
      transfers,
      budgetId,
      '2026-07-01',
      'T',
      'pushed-t'
    );
    await s.transactions.addTransaction(
      asMilli(1_000),
      asMilli(0),
      b2.ID,
      transfers,
      budgetId,
      '2026-07-01',
      'T',
      'pushed-t'
    );

    const cases: [number, Record<string, unknown>, string][] = [
      [
        id,
        {},
        '"fields" must set at least one of: inflow, outflow, date, memo, payee, categoryId, accountId, cleared, time; unknown fields are not allowed.',
      ],
      [
        id,
        { amount: 1 },
        '"fields" must set at least one of: inflow, outflow, date, memo, payee, categoryId, accountId, cleared, time; unknown fields are not allowed.',
      ],
      [id, { cleared: 'yes' }, 'cleared must be true or false.'],
      [id, { time: '25:00' }, 'time must be "HH:MM" (24-hour) or null.'],
      [
        leg,
        { memo: 'x' },
        'Transfer transactions cannot be patched; split transactions only support memo, payee, cleared and time.',
      ],
      [id, { outflow: -1 }, 'outflow must be non-negative integer milliunits.'],
      [id, { inflow: '5' }, 'inflow must be non-negative integer milliunits.'],
      [id, { inflow: 5_000 }, 'Exactly one of inflow or outflow must be non-zero.'],
      [id, { outflow: 0 }, 'Exactly one of inflow or outflow must be non-zero.'],
      [id, { accountId: 0 }, 'accountId must be a positive integer.'],
      [id, { categoryId: 1.5 }, 'categoryId must be a positive integer.'],
      [id, { accountId: foreignAccount }, 'Account must belong to the transaction budget.'],
      [id, { categoryId: foreignCategory }, 'Category must belong to the transaction budget.'],
      [id, { date: '2026-02-30' }, 'date must be a valid YYYY-MM-DD date.'],
      [id, { date: '2026-7-1' }, 'date must be a valid YYYY-MM-DD date.'],
      [id, { memo: 5 }, 'memo must be a string.'],
      [id, { payee: 5 }, 'payee must be a string or null.'],
      // No GBP rate is stored and fetch fails.
      [id, { accountId: gbp.ID }, 'No exchange rate available for this update.'],
    ];
    for (const [target, fields, message] of cases) {
      await expect(
        s.transactions.updatePushedTransaction(target, fields),
        JSON.stringify(fields)
      ).rejects.toThrow(message);
    }
    expect(amounts(s, id)).toMatchObject({ outNative: 12_000, outConv: 12_000 });
    expect(s.transactions.getTransactionByID(id).AccountID).toBe(usd.ID);
    expect(balances(s, usd.ID)).toEqual({ native: -13_000, converted: -13_000 });

    // A valid patch returns the keys it applied.
    expect(
      await s.transactions.updatePushedTransaction(id, { outflow: 15_000, payee: '  Deli ' })
    ).toEqual(['outflow', 'payee']);
    expect(s.transactions.getTransactionByID(id).Payee).toBe('Deli');
    expect(balances(s, usd.ID)).toEqual({ native: -16_000, converted: -16_000 });
  });
});
