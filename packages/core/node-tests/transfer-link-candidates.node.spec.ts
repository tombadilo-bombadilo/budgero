import { describe, expect, it } from 'vitest';
import { NodeSqlJsAdapter, ServiceManager, type DatabaseAdapter, asMilli } from '../src';

async function setup() {
  const adapter = await NodeSqlJsAdapter.create();
  const sm = new ServiceManager();
  await sm.initialize(adapter as DatabaseAdapter);
  const services = sm.getServices();
  const budgetId = await services.budgets.createBudget({
    name: 'Transfer Link',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: false,
  });
  const group = services.categories.addCategoryGroup('G', budgetId);
  const foodCategoryId = services.categories.addCategory(group, budgetId, 'Food');
  const incomeCategoryId = services.categories.addCategory(group, budgetId, 'Income');
  const checking = (
    await services.accounts.createAccount('Checking', budgetId, 'checking', 'USD', 0)
  ).ID;
  const savings = (await services.accounts.createAccount('Savings', budgetId, 'savings', 'USD', 0))
    .ID;

  const add = (opts: {
    accountId?: number;
    date: string;
    inflow?: number;
    outflow?: number;
    payee?: string;
    memo?: string;
    categoryId?: number;
    transferId?: string;
  }) =>
    services.transactions.addTransaction(
      asMilli(opts.inflow ?? 0),
      asMilli(opts.outflow ?? 0),
      opts.accountId ?? savings,
      opts.categoryId ?? incomeCategoryId,
      budgetId,
      opts.date,
      opts.memo ?? '',
      opts.transferId ?? '',
      opts.payee ?? ''
    );

  return { adapter, services, budgetId, checking, savings, foodCategoryId, incomeCategoryId, add };
}

describe('TransactionService.findTransferLinkCandidates', () => {
  it('returns opposite-direction transactions ordered nearest to referenceDate first', async () => {
    const { services, savings, checking, add } = await setup();
    await add({ date: '2026-09-20', inflow: 50_000, payee: 'Farther back' });
    await add({ date: '2026-09-27', inflow: 50_000, payee: 'One day later' });
    await add({ date: '2026-09-26T09:15:00', inflow: 50_000, payee: 'Same day' });
    await add({ date: '2026-10-15', inflow: 50_000, payee: 'Much later' });
    await add({ date: '2026-09-26', outflow: 50_000, payee: 'Wrong direction' });
    await add({ accountId: checking, date: '2026-09-26', inflow: 50_000, payee: 'Other account' });

    const candidates = services.transactions.findTransferLinkCandidates({
      accountId: savings,
      direction: 'inflow',
      referenceDate: '2026-09-26',
    });

    expect(candidates.map((c) => c.Payee)).toEqual([
      'Same day',
      'One day later',
      'Farther back',
      'Much later',
    ]);
    expect(candidates[0]).toMatchObject({
      AmountNative: 50_000,
      Category: 'Income',
      Cleared: false,
    });
  });

  it('filters by exactAmountNative when provided and allows any amount when omitted', async () => {
    const { services, savings, add } = await setup();
    await add({ date: '2026-09-26', inflow: 50_000, payee: 'Exact' });
    await add({ date: '2026-09-26', inflow: 49_500, payee: 'Close' });

    expect(
      services.transactions
        .findTransferLinkCandidates({
          accountId: savings,
          direction: 'inflow',
          referenceDate: '2026-09-26',
          exactAmountNative: 50_000,
        })
        .map((c) => c.Payee)
    ).toEqual(['Exact']);

    expect(
      services.transactions
        .findTransferLinkCandidates({
          accountId: savings,
          direction: 'inflow',
          referenceDate: '2026-09-26',
        })
        .map((c) => c.Payee)
        .sort()
    ).toEqual(['Close', 'Exact']);

    expect(
      services.transactions.findTransferLinkCandidates({
        accountId: savings,
        direction: 'inflow',
        referenceDate: '2026-09-26',
        exactAmountNative: 0,
      })
    ).toEqual([]);
  });

  it('excludes transfers, reconciled, split, warranty, recurring, and pending bank-review rows', async () => {
    const { adapter, services, budgetId, savings, foodCategoryId, add } = await setup();
    const eligible = await add({ date: '2026-09-26', inflow: 10_000, payee: 'Eligible' });
    await add({ date: '2026-09-26', inflow: 10_000, payee: 'Transfer', transferId: 'tr-1' });
    const reconciled = await add({ date: '2026-09-26', inflow: 10_000, payee: 'Reconciled' });
    const split = await add({ date: '2026-09-26', inflow: 10_000, payee: 'Split' });
    const warranty = await add({ date: '2026-09-26', inflow: 10_000, payee: 'Warranty' });
    const recurring = await add({ date: '2026-09-26', inflow: 10_000, payee: 'Recurring' });
    const pendingReview = await add({
      date: '2026-09-26',
      inflow: 10_000,
      payee: 'Pending Review',
    });
    const resolvedReview = await add({
      date: '2026-09-25',
      inflow: 10_000,
      payee: 'Resolved Review',
    });

    adapter.exec(`UPDATE transactions SET Reconciled = 1, Cleared = 1 WHERE ID = ${reconciled}`);
    await services.transactions.saveSplitTransaction(split, {
      splits: [5_000, 5_000].map((inflow, OrderIndex) => ({
        CategoryID: foodCategoryId,
        Memo: '',
        InflowConverted: asMilli(inflow),
        OutflowConverted: asMilli(0),
        OrderIndex,
      })),
    });
    adapter.exec(
      `INSERT INTO warranties (BudgetID, Name, ExpiresAt, TransactionID)
       VALUES (${budgetId}, 'Laptop', '2027-09-26', ${warranty})`
    );
    adapter.exec(
      `INSERT INTO recurring_transactions
         (BudgetID, AccountID, Name, Amount, Direction, ScheduleJSON)
       VALUES (${budgetId}, ${savings}, 'Payroll', 10, 'inflow', '{}')`
    );
    adapter.exec(
      `INSERT INTO recurring_transaction_occurrences
         (RecurringTransactionID, BudgetID, DueDate, Status, TransactionID)
       VALUES ((SELECT MAX(ID) FROM recurring_transactions), ${budgetId}, '2026-09-26', 'posted', ${recurring})`
    );
    adapter.exec(
      `INSERT INTO bank_reviews
         (BudgetID, AccountID, OperationID, IdentityJSON, CandidateTransactionID, Status)
       VALUES (${budgetId}, ${savings}, 'op-pending', '{}', ${pendingReview}, 'pending')`
    );
    adapter.exec(
      `INSERT INTO bank_reviews
         (BudgetID, AccountID, OperationID, IdentityJSON, CandidateTransactionID, Status)
       VALUES (${budgetId}, ${savings}, 'op-resolved', '{}', ${resolvedReview}, 'resolved')`
    );

    const ids = services.transactions
      .findTransferLinkCandidates({
        accountId: savings,
        direction: 'inflow',
        referenceDate: '2026-09-26',
      })
      .map((c) => c.ID);

    expect(ids).toEqual([eligible, resolvedReview]);
  });

  it('matches search against payee, memo, category, and date', async () => {
    const { services, savings, foodCategoryId, add } = await setup();
    await add({
      date: '2026-09-26',
      outflow: 10_000,
      payee: 'SimpleFIN Transfer',
      memo: 'Monthly savings',
      categoryId: foodCategoryId,
    });
    await add({
      date: '2026-08-14',
      outflow: 20_000,
      payee: 'ATM 100%_fee',
      memo: 'Cash withdrawal',
    });

    const search = (q: string) =>
      services.transactions
        .findTransferLinkCandidates({
          accountId: savings,
          direction: 'outflow',
          referenceDate: '2026-09-26',
          search: q,
        })
        .map((c) => c.Payee);

    expect(search('simplefin')).toEqual(['SimpleFIN Transfer']);
    expect(search('savings')).toEqual(['SimpleFIN Transfer']);
    expect(search('food')).toEqual(['SimpleFIN Transfer']);
    expect(search('2026-08')).toEqual(['ATM 100%_fee']);
    expect(search('100%_')).toEqual(['ATM 100%_fee']);
  });
});
