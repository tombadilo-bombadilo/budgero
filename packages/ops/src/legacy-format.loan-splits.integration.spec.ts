/**
 * Split lines that pay an on-budget loan or mortgage are spending in the
 * loan's linked category from format 11 on. Calls the rule changes go out as
 * format 11, so older devices stop with "update required"; every other split
 * keeps its format. The rule applies only to calls that carry the format: a
 * change saved by an older build gives the old result on this build too.
 */
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// The integration test needs the Node database adapter; production uses the browser entry.
// eslint-disable-next-line no-restricted-imports
import { asMilli, NodeSqlJsAdapter, ServiceManager, type Services } from '@budgero/core';
import { mutationFormatVersion } from '@budgero/runtime';
import { executeMutationOp, getUndoSpec, prepareMutationArgs } from './op-code-registry';

const runtime = vi.hoisted(() => ({ services: undefined as Services | undefined }));
vi.mock('@budgero/ops/runtime', () => ({
  getRuntime: () => ({ services: () => runtime.services }),
}));

const LOAN_SPLITS = 11;
const DATE = '2026-09-10';

let s: Services;
let budgetId: number;
let checking: number;
let savings: number;
let loan: number;
let tracked: number;
let groceries: number;
let linked: number;

type Args = Record<string, unknown>;

const sentFormat = async (op: string, args: Args) =>
  mutationFormatVersion(op, await prepareMutationArgs(op, args));
const run = async (op: string, args: Args) =>
  executeMutationOp(op, await prepareMutationArgs(op, args));
/** The call as an older build saved it: no format marker, no prepare. */
const replayOld = (op: string, args: Args) => executeMutationOp(op, args);

const add = (lines: Args[], outflow = 300_000) => ({
  budgetId,
  accountId: checking,
  inflow: 0,
  outflow,
  date: DATE,
  memo: 'payment',
  payee: 'Bank',
  splits: lines,
});
const principal = (extra: Args = {}) => ({ transferAccountId: loan, outflow: 250_000, ...extra });
const interest = () => ({ categoryId: groceries, outflow: 50_000 });
const saved = (id: number) =>
  s.splits.getSplits(id).map((line) => [line.CategoryID ?? null, Number(line.OutflowNative)]);
const numbers = () => ({
  rows: s.monthlyBudgets
    .getMonthlyBudget('2026-09', budgetId)
    .map((row) => [row.CategoryID, row.Activity, row.Available]),
  rta: s.monthlyBudgets.getReadyToAssign(budgetId, '2026-09'),
  balances: s.accounts.listAccounts(budgetId).map((row) => [row.ID, row.BalanceNative]),
});

/** Runs an op, undoes it, and returns the numbers after each step. */
async function undone(op: string, args: Args) {
  const prepared = await prepareMutationArgs(op, args);
  const spec = getUndoSpec(op)!;
  const before = await spec.capture?.(prepared);
  const result = await executeMutationOp(op, prepared);
  const after = numbers();
  for (const call of spec.build(prepared, result, before) ?? []) await run(call.op, call.args);
  return { after, undone: numbers() };
}

beforeEach(async () => {
  const manager = new ServiceManager();
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(resolve(process.cwd(), '../core'));
  try {
    await manager.initialize(await NodeSqlJsAdapter.create());
  } finally {
    cwd.mockRestore();
  }
  s = manager.getServices();
  runtime.services = s;
  budgetId = await s.budgets.createBudget({
    name: 'Loans',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  const account = async (name: string, type: string, onBudget = true) =>
    (await s.accounts.createAccount(name, budgetId, type, 'USD', asMilli(0), undefined, onBudget))
      .ID;
  checking = await account('Checking', 'Checking');
  savings = await account('Savings', 'Savings');
  loan = await account('Car Loan', 'Loan');
  tracked = await account('House', 'Mortgage', false);
  const categories = s.categories.getAllCategories(budgetId);
  const named = (name: string) => categories.find((category) => category.Name === name)!.ID;
  linked = named('Car Loan');
  groceries = categories.find(
    (category) =>
      !['Income', 'Uncategorized', 'Transfers', 'Car Loan', 'House'].includes(category.Name)
  )!.ID;
  await s.transactions.addTransaction(
    asMilli(0),
    asMilli(400_000),
    loan,
    named('Transfers'),
    budgetId,
    '2026-09-01',
    'Opening'
  );
});

describe('split payments to an on-budget loan', () => {
  it('only calls with such a line ask for format 11', async () => {
    expect(await sentFormat('transactions.add', add([principal(), interest()]))).toBe(LOAN_SPLITS);
    for (const other of [savings, tracked]) {
      const lines = [principal({ transferAccountId: other }), interest()];
      expect(await sentFormat('transactions.add', add(lines))).toBeLessThan(LOAN_SPLITS);
    }
    const id = (await run('transactions.add', add([interest()], 50_000))) as number;
    const save = (target: number) => ({
      transactionId: id,
      splits: [{ transfer_account_id: target, outflow: 50_000 }],
    });
    for (const op of ['transactions.upsertSplits', 'transactions.saveSplits']) {
      expect(await sentFormat(op, save(loan))).toBe(LOAN_SPLITS);
      expect(await sentFormat(op, save(savings))).toBeLessThan(LOAN_SPLITS);
    }
    const inflow = {
      transactionId: id,
      splits: [
        { transfer_account_id: loan, inflow: 10_000 },
        { category_id: groceries, outflow: 60_000 },
      ],
    };
    expect(await sentFormat('transactions.saveSplits', inflow)).toBeLessThan(LOAN_SPLITS);
  });

  it('edits, copies and restores of a payment ask for it, other splits do not', async () => {
    const id = (await run('transactions.add', add([principal(), interest()]))) as number;
    const plain = (await run('transactions.add', add([interest()], 50_000))) as number;
    const calls = (row: number): [string, Args][] => [
      ['transactions.updateColumn', { id: row, columnName: 'OutflowNative', newValue: 1000 }],
      ['transactions.moveToNewAccount', { transactionId: row, newAccountId: savings }],
      ['transactions.batchEdit', { edits: [{ id: row, accountId: savings }] }],
      ['transactions.duplicate', { ids: [row] }],
      ['transactions.restore', { snapshot: s.transactions.captureRestoreSnapshot([row]) }],
    ];
    for (const [op, args] of calls(id)) expect([op, await sentFormat(op, args)]).toEqual([op, 11]);
    for (const [op, args] of calls(plain)) {
      expect([op, (await sentFormat(op, args)) < LOAN_SPLITS]).toEqual([op, true]);
    }
    const memo = { id, columnName: 'Memo', newValue: 'x' };
    expect(await sentFormat('transactions.updateColumn', memo)).toBeLessThan(LOAN_SPLITS);
  });

  it('replaces a category the call names; savings lines still refuse one', async () => {
    const id = (await run(
      'transactions.add',
      add([principal({ categoryId: groceries }), interest()])
    )) as number;
    expect(saved(id)).toEqual([
      [linked, 250_000],
      [groceries, 50_000],
    ]);
    await expect(
      run(
        'transactions.add',
        add([principal({ transferAccountId: savings, categoryId: groceries }), interest()])
      )
    ).rejects.toThrow(/not both/);
  });

  it('a change saved by an older build replays with the old result', async () => {
    const id = (await replayOld('transactions.add', add([principal(), interest()]))) as number;
    expect(saved(id)[0]).toEqual([null, 250_000]);
    // An unrelated edit does not rewrite it.
    await run('transactions.updateColumn', { id, columnName: 'Date', newValue: '2026-09-11' });
    expect(saved(id)[0]).toEqual([null, 250_000]);
    // Saving the lines again corrects it.
    await run('transactions.upsertSplits', { transactionId: id, splits: s.splits.getSplits(id) });
    expect(saved(id)[0]).toEqual([linked, 250_000]);
    // An older build's amount edit of a corrected split only scales its lines.
    await replayOld('transactions.updateColumn', {
      id,
      columnName: 'OutflowNative',
      newValue: 600_000,
    });
    expect(saved(id)).toEqual([
      [linked, 500_000],
      [groceries, 100_000],
    ]);
  });

  it('undo puts the exact numbers back: add, amount, account, lines, delete', async () => {
    const start = numbers();
    const added = await undone('transactions.add', add([principal(), interest()]));
    expect(added.undone).toEqual(start);
    expect(added.after).not.toEqual(start);

    const id = (await run('transactions.add', add([principal(), interest()]))) as number;
    const lines = saved(id);
    const paid = numbers();
    const edits: [string, Args][] = [
      ['transactions.updateColumn', { id, columnName: 'OutflowNative', newValue: 900_000 }],
      ['transactions.updateColumn', { id, columnName: 'AccountID', newValue: tracked }],
      ['transactions.moveToNewAccount', { transactionId: id, newAccountId: tracked }],
      ['transactions.batchEdit', { edits: [{ id, accountId: tracked }] }],
      [
        'transactions.saveSplits',
        { transactionId: id, splits: [{ transfer_account_id: savings, outflow: 300_000 }] },
      ],
      ['transactions.clearSplits', { transactionId: id }],
      ['transactions.delete', { id }],
    ];
    for (const [op, args] of edits) {
      const step = await undone(op, args);
      expect([op, step.undone]).toEqual([op, paid]);
      expect(step.after).not.toEqual(paid);
      expect(saved(id)).toEqual(lines);
    }
  });

  it('undo of a move leaves a payment saved before the rule a transfer', async () => {
    const id = (await replayOld('transactions.add', add([principal(), interest()]))) as number;
    const before = numbers();
    const step = await undone('transactions.moveToNewAccount', {
      transactionId: id,
      newAccountId: tracked,
    });
    expect(step.undone).toEqual(before);
    expect(saved(id)[0]).toEqual([null, 250_000]);
  });

  it('undo of a payment that created the loan category keeps the link valid', async () => {
    s.accounts.updateAccount(loan, 'Car Loan', 'Loan', 'USD', {});
    const fresh = await s.accounts.createAccount('Van', budgetId, 'Checking', 'USD', asMilli(0));
    // A loan without a linked category, as older imports left some.
    (s.accounts as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): void } } }).db
      .prepare("UPDATE accounts SET Type = 'Loan', Metadata = '{}' WHERE ID = ?")
      .run(fresh.ID);
    await s.transactions.addTransaction(
      asMilli(0),
      asMilli(400_000),
      fresh.ID,
      groceries,
      budgetId,
      '2026-09-01',
      'Opening'
    );
    const before = numbers();
    const args = add([principal({ transferAccountId: fresh.ID }), interest()]);
    const step = await undone('transactions.add', args);
    expect(step.undone.balances).toEqual(before.balances);
    expect(step.undone.rta).toEqual(before.rta);
    const raw = s.accounts.getAccount(fresh.ID).Metadata;
    const link = (typeof raw === 'string' ? JSON.parse(raw) : raw).linked_category_id as number;
    expect(s.categories.getCategory(link).Name).toBe('Van');
  });

  it('copies in one call share the debt left', async () => {
    const first = (await run('transactions.add', add([principal()], 250_000))) as number;
    const { created } = (await run('transactions.duplicate', { ids: [first] })) as {
      created: number[];
    };
    expect(saved(created[0])).toEqual([
      [linked, 150_000],
      [null, 100_000],
    ]);
  });

  it('a recurring posting follows the rule', async () => {
    const template = await s.recurring.createRecurringTransaction({
      budgetId,
      accountId: checking,
      name: 'Loan',
      amount: asMilli(300_000),
      direction: 'outflow',
      schedule: { frequency: 'monthly', interval: 1, startDate: '2026-09-15', dayOfMonth: 15 },
      splits: [
        {
          categoryId: null,
          transferAccountId: loan,
          inflow: 0,
          outflow: 250_000,
          memo: '',
          payee: '',
        },
        {
          categoryId: groceries,
          transferAccountId: null,
          inflow: 0,
          outflow: 50_000,
          memo: '',
          payee: '',
        },
      ],
    } as never);
    const args = {
      budgetId,
      options: { recurringTransactionId: template.id, dueDate: '2026-09-15' },
    };
    expect(await sentFormat('recurring.markReady', args)).toBe(LOAN_SPLITS);
    const posted = (await run('recurring.markReady', args)) as { transactionId: number };
    expect(saved(posted.transactionId)[0]).toEqual([linked, 250_000]);
  });

  it('a rule that changes the amount measures the payment again', async () => {
    const id = (await run('transactions.add', add([principal()], 250_000))) as number;
    const rule = s.rules.createRule({
      budgetId,
      name: 'Bigger',
      conditions: [],
      actions: [{ type: 'amount.set', payload: { amount: -600_000 } }],
    });
    const args = { ruleId: rule.id, options: { transactionIds: [id] } };
    expect(await sentFormat('rules.execute', args)).toBe(LOAN_SPLITS);
    await run('rules.execute', args);
    expect(saved(id)).toEqual([
      [linked, 400_000],
      [null, 200_000],
    ]);
  });

  it('a loan joining the budget keeps its payments as spending, with format 11', async () => {
    const row = s.accounts.getAccount(tracked);
    const id = (await run(
      'transactions.add',
      add([principal({ transferAccountId: tracked, categoryId: groceries })], 250_000)
    )) as number;
    const args = { id: tracked, name: row.Name, type: row.Type, currency: 'USD', onBudget: true };
    expect(await sentFormat('accounts.update', args)).toBe(LOAN_SPLITS);
    await run('accounts.update', args);
    expect(saved(id)).toEqual([[groceries, 250_000]]);
  });
});
