/**
 * Characterization tests for RulesService run history before rules/index.ts
 * is split: undo / redo of old runs whose change rows carry no row journal
 * (logged before journals existed, or by autofill), what undo skips when the
 * values to restore point at deleted rows, putting back change rows lost
 * after sync on redo, and matchingTransactionIds.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { NodeSqlJsAdapter, ServiceManager, asMilli, type DatabaseAdapter } from '../src';
import type { TransactionRuleRunChange } from '../src/services/rules';

const DATE = '2026-04-01';
const COMPLETED_AT = '2026-04-01T10:00:00.000Z';

let adapter: DatabaseAdapter;
let s: ReturnType<ServiceManager['getServices']>;
let b: number;
let checking: number;
let savings: number;
let food: number;
let fun: number;
let l0: number;
let l1: number;

beforeEach(async () => {
  adapter = await NodeSqlJsAdapter.create();
  const manager = new ServiceManager();
  await manager.initialize(adapter);
  s = manager.getServices();
  b = await s.budgets.createBudget({
    name: 'Rule history',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  checking = (await s.accounts.createAccount('Checking', b, 'checking', 'USD', asMilli(0))).ID;
  savings = (await s.accounts.createAccount('Savings', b, 'savings', 'USD', asMilli(0))).ID;
  const group = s.categories.addCategoryGroup('Life', b);
  food = s.categories.addCategory(group, b, 'Food');
  fun = s.categories.addCategory(group, b, 'Fun');
  l0 = s.labels.addLabel(b, 'Old label', '#111111');
  l1 = s.labels.addLabel(b, 'New label', '#222222');
});

const tx = (id: number) => s.transactions.getTransactionByID(id);
const view = (id: number) => {
  const t = tx(id);
  return {
    account: t.AccountID,
    category: t.CategoryID,
    memo: t.Memo,
    payee: t.Payee ?? null,
    label: t.LabelID ?? null,
    out: t.OutflowNative,
  };
};
const balance = (account: number) => s.accounts.getAccount(account).BalanceNative;

function legacyRun(ruleName = 'legacy') {
  const rule = s.rules.createRule({
    budgetId: b,
    name: ruleName,
    conditions: [],
    actions: [],
  });
  const run = s.rules.createRun({
    ruleId: rule.id,
    trigger: 'manual',
    status: 'completed',
    completedAt: COMPLETED_AT,
    transactionCount: 1,
  });
  const log = (
    transactionId: number,
    field: string,
    oldValue: unknown,
    newValue: unknown,
    metadata?: Record<string, unknown>
  ) =>
    s.rules.logRunChange({
      runId: run.id,
      ruleId: rule.id,
      transactionId,
      actionType: field,
      field,
      oldValue,
      newValue,
      metadata,
    });
  return { rule, run, log };
}

/** A row as a legacy run left it: moved, recategorized, renamed and labelled. */
async function rowChangedByLegacyRun() {
  const id = await s.transactions.addTransaction(
    asMilli(0),
    asMilli(10_000),
    checking,
    food,
    b,
    DATE,
    'coffee',
    '',
    'Old',
    l0
  );
  await s.transactions.updateTransaction(
    id,
    asMilli(0),
    asMilli(10_000),
    savings,
    fun,
    DATE,
    'coffee!',
    'New'
  );
  s.transactions.setTransactionLabel(id, l1);
  return id;
}

describe('legacy rule runs without a row journal', () => {
  it('undo restores account, category, memo, payee and label; redo re-applies them', async () => {
    const id = await rowChangedByLegacyRun();
    const { run, log } = legacyRun();
    log(id, 'memo', 'coffee', 'coffee!');
    log(id, 'categoryId', food, fun);
    log(id, 'accountId', checking, savings);
    log(id, 'payee', 'Old', 'New');
    log(id, 'labelId', l0, l1);
    const applied = view(id);
    expect(applied).toEqual({
      account: savings,
      category: fun,
      memo: 'coffee!',
      payee: 'New',
      label: l1,
      out: 10_000,
    });

    const undone = await s.rules.undoRun(run.id);
    expect(undone.restoredTransactions).toBe(1);
    expect(undone.run.status).toBe('undone');
    expect(undone.run.notes).toBe('Run undone and transactions restored.');
    expect(view(id)).toEqual({
      account: checking,
      category: food,
      memo: 'coffee',
      payee: 'Old',
      label: l0,
      out: 10_000,
    });
    // characterization: looks wrong, see report. The restore moves the row
    // back through updateTransaction, which recalculates only the account the
    // row lands in: Savings keeps -10.00 although it holds no rows.
    expect([balance(checking), balance(savings)]).toEqual([-10_000, -10_000]);
    expect(s.transactions.getTransactionsByAccount(savings)).toEqual([]);

    const redone = await s.rules.redoRun(run.id);
    expect(redone.restoredTransactions).toBe(1);
    expect(redone.run).toMatchObject({ status: 'completed', transactionCount: 1 });
    // Without options.run the redo takes off the note the undo appended,
    // putting the run row back as the run left it.
    expect(redone.run.notes).toBe(run.notes);
    expect(view(id)).toEqual(applied);
    // Same as above, the other way round: Checking keeps a stale -10.00.
    expect([balance(checking), balance(savings)]).toEqual([-10_000, -10_000]);
    expect(s.transactions.getTransactionsByAccount(checking)).toEqual([]);
  });

  it('redo falls back to newValue for memo and payee and to nothing when both are missing', async () => {
    const id = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(5_000),
      checking,
      food,
      b,
      DATE,
      'tea',
      '',
      'Shop',
      l0
    );
    const { run, log } = legacyRun();
    log(id, 'memo', 'tea', null, { oldMemo: 'tea' });
    log(id, 'payee', 'Shop', 'Cafe');
    log(id, 'labelId', l0, null, { previousLabelId: l0 });
    log(id, 'categoryId', food, fun, { previousCategoryId: food, nextCategoryId: fun });
    await s.rules.undoRun(run.id);
    expect(view(id)).toMatchObject({ memo: 'tea', payee: 'Shop', label: l0, category: food });

    await s.rules.redoRun(run.id);
    // memo: no newMemo and a non-string newValue -> ''; label: null newValue clears it.
    expect(view(id)).toEqual({
      account: checking,
      category: fun,
      memo: '',
      payee: 'Cafe',
      label: null,
      out: 5_000,
    });
    expect(balance(checking)).toBe(-5_000);
  });

  it('undo keeps the current category and label when the old ones were deleted', async () => {
    const id = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(10_000),
      checking,
      food,
      b,
      DATE,
      'coffee',
      '',
      'Old',
      l0
    );
    s.transactions.updatePlainTransactionMetadata(id, fun, 'coffee!', 'New');
    s.transactions.setTransactionLabel(id, l1);
    const { run, log } = legacyRun();
    log(id, 'memo', 'coffee', 'coffee!');
    log(id, 'categoryId', food, fun);
    log(id, 'labelId', l0, l1);
    log(id, 'payee', 'Old', 'New');

    s.categories.deleteCategory(food);
    s.labels.deleteLabel(l0, b);

    const undone = await s.rules.undoRun(run.id);
    expect(undone.restoredTransactions).toBe(1);
    expect(view(id)).toEqual({
      account: checking,
      category: fun,
      memo: 'coffee',
      payee: 'Old',
      label: l1,
      out: 10_000,
    });
  });

  it('undo skips a row whose old account was deleted, with all its other changes', async () => {
    const id = await rowChangedByLegacyRun();
    const { run, log } = legacyRun();
    log(id, 'memo', 'coffee', 'coffee!');
    log(id, 'accountId', checking, savings);
    const before = view(id);

    s.accounts.deleteAccount(checking);

    const undone = await s.rules.undoRun(run.id);
    expect(undone.restoredTransactions).toBe(0);
    expect(undone.run.status).toBe('undone');
    expect(view(id)).toEqual(before);
    expect(balance(savings)).toBe(-10_000);
  });

  it('redo without options.run keeps the notes the run had before the undo', async () => {
    const id = await rowChangedByLegacyRun();
    const { rule } = legacyRun();
    const run = s.rules.createRun({
      ruleId: rule.id,
      trigger: 'manual',
      status: 'partial',
      completedAt: COMPLETED_AT,
      transactionCount: 1,
      notes: 'Skipped 2 rows',
    });
    s.rules.logRunChange({
      runId: run.id,
      ruleId: rule.id,
      transactionId: id,
      actionType: 'memo',
      field: 'memo',
      oldValue: 'coffee',
      newValue: 'coffee!',
    });

    const undone = await s.rules.undoRun(run.id);
    expect(undone.run.notes).toBe('Skipped 2 rows\nRun undone and transactions restored.');
    const redone = await s.rules.redoRun(run.id);
    expect(redone.run.notes).toBe('Skipped 2 rows');
  });

  it('undo of a run with no logged changes only marks it undone', async () => {
    const { run } = legacyRun();
    const undone = await s.rules.undoRun(run.id);
    expect(undone).toEqual({
      run: expect.objectContaining({
        status: 'undone',
        notes: 'Marked as undone (no changes recorded).',
      }),
      restoredTransactions: 0,
    });
  });
});

describe('redo puts back change rows lost after sync', () => {
  it('re-inserts snapshot rows under their IDs and ignores rows that do not belong', async () => {
    const id = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(3_000),
      checking,
      food,
      b,
      DATE,
      'coffee beans'
    );
    const gone = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(1_000),
      checking,
      food,
      b,
      DATE,
      'coffee gone'
    );
    const rule = s.rules.createRule({
      budgetId: b,
      name: 'memo',
      conditions: [{ field: 'memo', operator: 'contains', value: 'coffee' }],
      actions: [{ type: 'memo.set', payload: { memo: 'Coffee' } }],
      mode: 'one_time',
    });
    const execution = await s.rules.executeRule(rule.id);
    const logged = s.rules.listRunChanges(execution.run.id);
    expect(logged.map((c) => [c.transactionId, c.field])).toEqual([
      [id, 'memo'],
      [gone, 'memo'],
    ]);
    await s.rules.undoRun(execution.run.id);
    expect(tx(id).Memo).toBe('coffee beans');

    // The change rows are lost (as after a sync), and one transaction is gone.
    adapter
      .prepare('DELETE FROM transaction_rule_run_changes WHERE RunID = ?')
      .run(execution.run.id);
    s.transactions.deleteTransaction(gone);
    const foreign: TransactionRuleRunChange = { ...logged[0]!, id: 9_999, runId: 12_345 };

    const redone = await s.rules.redoRun(execution.run.id, {
      changes: [...logged, foreign],
      run: { status: 'completed' },
    });
    expect(redone.restoredTransactions).toBe(1);
    expect(tx(id).Memo).toBe('Coffee');
    expect(s.rules.listRunChanges(execution.run.id).map((c) => [c.id, c.transactionId])).toEqual([
      [logged[0]!.id, id],
    ]);
  });
});

describe('matchingTransactionIds', () => {
  it('returns the rows a rule would hit, oldest first, optionally limited to given ids', async () => {
    const add = (memo: string, date: string, budget = b, account = checking) =>
      s.transactions.addTransaction(asMilli(0), asMilli(1_000), account, food, budget, date, memo);
    const late = await add('coffee late', '2026-04-03');
    const tea = await add('tea', '2026-04-01');
    const early = await add('Coffee early', '2026-04-02');
    const sameDay = await add('iced coffee', '2026-04-02');

    const coffee = s.rules.createRule({
      budgetId: b,
      name: 'coffee',
      conditions: [{ field: 'memo', operator: 'contains', value: 'coffee' }],
      actions: [{ type: 'memo.set', payload: { memo: 'x' } }],
    });
    expect(s.rules.matchingTransactionIds(coffee.id)).toEqual([early, sameDay, late]);
    expect(s.rules.matchingTransactionIds(coffee.id, [late, tea, early])).toEqual([early, late]);
    expect(s.rules.matchingTransactionIds(coffee.id, [])).toEqual([early, sameDay, late]);

    const other = await s.budgets.createBudget({
      name: 'Other',
      display_currency: 'USD',
      badge_icon: 'dollar',
      number_format: '123,456.78',
      create_default_categories: true,
    });
    const otherAccount = (
      await s.accounts.createAccount('Other', other, 'checking', 'USD', asMilli(0))
    ).ID;
    const otherCoffee = await s.transactions.addTransaction(
      asMilli(0),
      asMilli(1_000),
      otherAccount,
      s.categories.getCategoryByName('Income', other)!.ID,
      other,
      '2026-04-01',
      'coffee elsewhere'
    );
    // Rows of another budget are never candidates, even by id.
    expect(s.rules.matchingTransactionIds(coffee.id, [otherCoffee, late])).toEqual([late]);

    const all = s.rules.createRule({ budgetId: b, name: 'all', conditions: [], actions: [] });
    expect(s.rules.matchingTransactionIds(all.id)).toEqual([tea, early, sameDay, late]);
    // No writes.
    expect(tx(late).Memo).toBe('coffee late');
    expect(() => s.rules.matchingTransactionIds(987_654)).toThrow();
  });
});
