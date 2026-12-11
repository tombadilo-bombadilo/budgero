import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ServiceManager, type Services } from '@budgero/core/browser';
import type { DatabaseAdapter } from '@budgero/core/database/interface.js';
import { asMilli, ZERO_MILLI } from '@budgero/core/money/index.js';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { assertOwnership } from '../src/writes/ownership.js';
import { SchemaError, validateArgs } from '../src/writes/schemas.js';

let s: Services;
const ids = {
  mine: 0,
  other: 0,
  acct: 0,
  acct2: 0,
  foreignAcct: 0,
  cat: 0,
  foreignCat: 0,
  group: 0,
  foreignGroup: 0,
  tx: 0,
  foreignTx: 0,
  label: 0,
  foreignLabel: 0,
};

beforeAll(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const db = await createHeadlessDatabase();
  const m = new ServiceManager();
  await m.initialize(db as DatabaseAdapter);
  s = m.getServices();
  const budget = (name: string) =>
    s.budgets.createBudget({
      name,
      display_currency: 'EUR',
      badge_icon: 'x',
      number_format: 'en-US',
      create_default_categories: true,
    });
  ids.mine = await budget('Mine');
  ids.other = await budget('Other');
  ids.acct = (
    await s.accounts.createAccount('Checking', ids.mine, 'checking', 'EUR', ZERO_MILLI)
  ).ID;
  ids.acct2 = (
    await s.accounts.createAccount('Savings', ids.mine, 'savings', 'EUR', ZERO_MILLI)
  ).ID;
  ids.foreignAcct = (
    await s.accounts.createAccount('Foreign', ids.other, 'checking', 'EUR', ZERO_MILLI)
  ).ID;
  const groceries = (b: number) =>
    s.categories.getAllCategories(b).find((c) => c.Name === 'Groceries')!;
  ids.cat = groceries(ids.mine).ID;
  ids.foreignCat = groceries(ids.other).ID;
  ids.group = groceries(ids.mine).CategoryGroupID;
  ids.foreignGroup = groceries(ids.other).CategoryGroupID;
  ids.tx = await s.transactions.addTransaction(
    ZERO_MILLI,
    asMilli(1000),
    ids.acct,
    ids.cat,
    ids.mine,
    '2026-11-01',
    'm',
    '',
    'Shop'
  );
  ids.foreignTx = await s.transactions.addTransaction(
    ZERO_MILLI,
    asMilli(1000),
    ids.foreignAcct,
    ids.foreignCat,
    ids.other,
    '2026-11-01',
    'm',
    '',
    'Shop'
  );
  ids.label = s.labels.addLabel(ids.mine, 'L', '#112233');
  ids.foreignLabel = s.labels.addLabel(ids.other, 'L', '#112233');
  vi.restoreAllMocks();
});

/** Validate then check ownership, as the write path does; returns the SchemaError field or 'ok'. */
const own = (op: string, args: unknown): string => {
  try {
    assertOwnership(op, validateArgs(op, args, { budgetId: ids.mine }), s, ids.mine);
    return 'ok';
  } catch (e) {
    if (e instanceof SchemaError) return e.field;
    throw e;
  }
};
const add = () => ({ accountId: ids.acct, categoryId: ids.cat, date: '2026-11-26', outflow: 500 });
const legs = (dest: number) => ({
  source: { accountId: ids.acct, date: '2026-11-26', outflow: 100 },
  destination: { accountId: dest, date: '2026-11-26', inflow: 100 },
});

describe('assertOwnership', () => {
  it('own references pass', () => {
    expect(
      own('transactions.add', {
        ...add(),
        labelId: ids.label,
        splits: [
          { categoryId: ids.cat, outflow: 300 },
          { transferAccountId: ids.acct2, outflow: 200 },
        ],
      })
    ).toBe('ok');
    expect(own('transactions.addTransfer', legs(ids.acct2))).toBe('ok');
    expect(
      own('transactions.updateColumn', { id: ids.tx, columnName: 'CategoryID', newValue: ids.cat })
    ).toBe('ok');
    expect(own('budgets.delete', { id: ids.mine })).toBe('ok');
  });

  it('categoryId of the other budget ⇒ schema categoryId', () => {
    expect(own('transactions.add', { ...add(), categoryId: ids.foreignCat })).toBe('categoryId');
    expect(
      own('monthlyBudgets.upsertAssignment', {
        categoryId: ids.foreignCat,
        amount: 1,
        month: '2026-11',
      })
    ).toBe('categoryId');
  });

  it('addTransfer destination account of the other budget ⇒ schema', () => {
    expect(own('transactions.addTransfer', legs(ids.foreignAcct))).toBe('destination.accountId');
  });

  it('updateColumn newValue category of the other budget ⇒ schema', () => {
    expect(
      own('transactions.updateColumn', {
        id: ids.tx,
        columnName: 'categoryid',
        newValue: ids.foreignCat,
      })
    ).toBe('newValue');
    expect(
      own('transactions.updateColumn', { id: ids.foreignTx, columnName: 'Memo', newValue: 'x' })
    ).toBe('id');
  });

  it('updateColumn AccountID: own account ok; foreign or missing account, transfer leg ⇒ newValue', async () => {
    expect(
      own('transactions.updateColumn', { id: ids.tx, columnName: 'AccountID', newValue: ids.acct2 })
    ).toBe('ok');
    expect(
      own('transactions.updateColumn', {
        id: ids.tx,
        columnName: 'AccountID',
        newValue: ids.foreignAcct,
      })
    ).toBe('newValue');
    expect(
      own('transactions.updateColumn', { id: ids.tx, columnName: 'AccountID', newValue: 999999 })
    ).toBe('newValue');
    const leg = await s.transactions.addTransaction(
      ZERO_MILLI,
      asMilli(5),
      ids.acct,
      ids.cat,
      ids.mine,
      '2026-11-02',
      '',
      'tid-1',
      'Shop'
    );
    expect(
      own('transactions.updateColumn', { id: leg, columnName: 'AccountID', newValue: ids.acct2 })
    ).toBe('newValue');
    expect(own('transactions.updateColumn', { id: leg, columnName: 'Memo', newValue: 'x' })).toBe(
      'ok'
    );
  });

  it("updateColumn AccountID onto a split line's transfer account ⇒ newValue; other accounts ok", async () => {
    const parent = await s.transactions.addTransaction(
      ZERO_MILLI,
      asMilli(10),
      ids.acct,
      ids.cat,
      ids.mine,
      '2026-11-03',
      '',
      '',
      'Shop'
    );
    const out = (o: number) => ({
      Memo: '',
      OrderIndex: o,
      InflowConverted: ZERO_MILLI,
      OutflowConverted: asMilli(o),
      InflowNative: ZERO_MILLI,
      OutflowNative: asMilli(o),
    });
    await s.splits.upsertSplits(parent, [
      { ...out(4), CategoryID: ids.cat },
      { ...out(6), TransferAccountID: ids.acct2 },
    ]);
    expect(
      own('transactions.updateColumn', { id: parent, columnName: 'AccountID', newValue: ids.acct2 })
    ).toBe('newValue');
    const third = (await s.accounts.createAccount('Cash', ids.mine, 'cash', 'EUR', ZERO_MILLI)).ID;
    expect(
      own('transactions.updateColumn', { id: parent, columnName: 'AccountID', newValue: third })
    ).toBe('ok');
    expect(
      own('transactions.updateColumn', { id: parent, columnName: 'AccountID', newValue: ids.acct })
    ).toBe('ok');
  });

  it.each([
    ['transactions.add', () => ({ ...add(), accountId: ids.foreignAcct }), 'accountId'],
    ['transactions.add', () => ({ ...add(), labelId: ids.foreignLabel }), 'labelId'],
    [
      'transactions.add',
      () => ({
        ...add(),
        splits: [
          { categoryId: ids.cat, outflow: 250 },
          { categoryId: ids.foreignCat, outflow: 250 },
        ],
      }),
      'splits.1.categoryId',
    ],
    [
      'transactions.add',
      () => ({ ...add(), splits: [{ transferAccountId: ids.foreignAcct, outflow: 500 }] }),
      'splits.0.transferAccountId',
    ],
    ['transactions.delete', () => ({ id: ids.foreignTx }), 'id'],
    ['transactions.delete', () => ({ id: 999_999 }), 'id'],
    ['transactions.deleteBatch', () => ({ ids: [ids.tx, ids.foreignTx] }), 'ids.1'],
    ['transactions.setCleared', () => ({ ids: [ids.foreignTx], cleared: true }), 'ids.0'],
    [
      'transactions.saveSplits',
      () => ({ transactionId: ids.foreignTx, splits: [] }),
      'transactionId',
    ],
    [
      'transactions.saveSplits',
      () => ({ transactionId: ids.tx, splits: [{ category_id: ids.foreignCat, outflow: 1000 }] }),
      'splits.0.category_id',
    ],
    [
      'transactions.batchEdit',
      () => ({ edits: [{ id: ids.tx, accountId: ids.foreignAcct }] }),
      'edits.0.accountId',
    ],
    [
      'transactions.reassign',
      () => ({ newCategoryId: ids.foreignCat, oldCategoryId: ids.cat }),
      'newCategoryId',
    ],
    ['transactions.reconcile', () => ({ accountId: ids.foreignAcct }), 'accountId'],
    ['categories.create', () => ({ parentId: ids.foreignGroup, name: 'c' }), 'parentId'],
    [
      'categories.moveToNewGroup',
      () => ({ categoryId: ids.cat, newGroupId: ids.foreignGroup }),
      'newGroupId',
    ],
    [
      'categories.deleteAndReassign',
      () => ({ id: ids.cat, reassignTo: ids.foreignCat }),
      'reassignTo',
    ],
    ['categoryGroups.update', () => ({ id: ids.foreignGroup, name: 'g' }), 'id'],
    ['accounts.update', () => ({ id: ids.foreignAcct, name: 'n' }), 'id'],
    ['accounts.setArchived', () => ({ id: ids.foreignAcct, archived: true }), 'id'],
    ['budgets.delete', () => ({ id: ids.other }), 'id'],
    [
      'recurring.create',
      () => ({
        input: {
          accountId: ids.acct,
          toAccountId: ids.foreignAcct,
          name: 'r',
          amount: 1,
          direction: 'outflow',
          schedule: { startDate: '2026-12-01' },
        },
      }),
      'input.toAccountId',
    ],
    ['recurring.update', () => ({ id: 999_999, patch: {} }), 'id'],
    [
      'rules.create',
      () => ({
        input: {
          name: 'r',
          mode: 'one_time',
          conditions: [],
          actions: [{ type: 'category.set', payload: { categoryId: ids.foreignCat } }],
        },
      }),
      'input.actions.0.payload.categoryId',
    ],
    [
      'rules.create',
      () => ({
        input: {
          name: 'r',
          mode: 'one_time',
          conditions: [{ field: 'account', operator: 'is', value: ids.foreignAcct }],
          actions: [],
        },
      }),
      'input.conditions.0.value',
    ],
    ['rules.execute', () => ({ ruleId: 999_999, options: { transactionIds: [ids.tx] } }), 'ruleId'],
  ])('%s with a foreign reference ⇒ schema %s', (op, args, f) => {
    expect(own(op, args())).toBe(f);
  });

  it('deleteByRef resolving to a row of the other budget ⇒ schema messageId', () => {
    // Push references resolve through the import ledger; stub only that lookup over the real services.
    const refs: Record<string, number> = {
      'push:own-ref': ids.tx,
      'push:foreign-ref': ids.foreignTx,
    };
    const svc = {
      ...s,
      importHistory: { duplicates: { findOperation: (k: string) => refs[k] } },
    } as unknown as Services;
    const check = (messageId: string) => {
      try {
        assertOwnership(
          'transactions.deleteByRef',
          validateArgs('transactions.deleteByRef', { messageId }, { budgetId: ids.mine }),
          svc,
          ids.mine
        );
        return 'ok';
      } catch (e) {
        return (e as SchemaError).field;
      }
    };
    expect(check('own-ref')).toBe('ok');
    expect(check('missing-ref')).toBe('ok');
    expect(check('foreign-ref')).toBe('messageId');
  });

  it('rules.execute transactionIds of the other budget ⇒ schema', () => {
    const rule = s.rules.createRule({
      budgetId: ids.mine,
      name: 'r',
      conditions: [],
      actions: [],
      mode: 'one_time',
    });
    expect(own('rules.execute', { ruleId: rule.id, options: { transactionIds: [ids.tx] } })).toBe(
      'ok'
    );
    expect(
      own('rules.execute', { ruleId: rule.id, options: { transactionIds: [ids.foreignTx] } })
    ).toBe('options.transactionIds.0');
  });
});
