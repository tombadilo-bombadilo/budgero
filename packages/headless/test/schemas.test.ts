import { describe, expect, it } from 'vitest';
import { OP_POLICY } from '../src/api/op-policy.js';
import {
  SCHEMAS,
  SchemaError,
  shapeOf,
  validateArgs,
  type RefKind,
} from '../src/writes/schemas.js';

const ctx = { budgetId: 7 };
const v = (op: string, args: unknown) => validateArgs(op, args, ctx);
/** The SchemaError's field, or a failure when it does not throw one. */
const field = (op: string, args: unknown): string => {
  try {
    v(op, args);
  } catch (e) {
    if (e instanceof SchemaError) return e.field;
    throw e;
  }
  throw new Error('no SchemaError');
};

const ADD = {
  accountId: 1,
  categoryId: 2,
  date: '2026-11-26',
  outflow: 12_500,
  memo: 'm',
  payee: 'Shop',
};
const ALWAYS = [
  'mutationId',
  'meta',
  'idempotencyKey',
  'opClock',
  'exchangeRateOverride',
  'fromPush',
  'mirror',
  'Mirror',
  'importIdentities',
  'currencyRates',
];

describe('validateArgs', () => {
  it('accepts a plain add and forces budgetId', () => {
    const out = v('transactions.add', { ...ADD, budgetId: 99 });
    expect(out).toEqual({ ...ADD, budgetId: 7 });
  });

  it('returns a copy', () => {
    const args = { ...ADD, splits: [{ categoryId: 2, outflow: 12_500 }] };
    const out = v('transactions.add', args);
    expect(out).not.toBe(args);
    expect(out.splits).not.toBe(args.splits);
    expect(args).not.toHaveProperty('budgetId');
  });

  it.each([[undefined], [null], [[]], ['x'], [3]])('non-object args %j ⇒ schema', (args) => {
    expect(field('transactions.add', args)).toBe('args');
  });

  it('unknown key ⇒ schema naming it', () => {
    expect(field('transactions.add', { ...ADD, bogus: 1 })).toBe('bogus');
    expect(
      field('transactions.add', {
        ...ADD,
        splits: [{ categoryId: 2, outflow: 12_500, pair_id: 'x' }],
      })
    ).toBe('splits.0.pair_id');
  });

  it.each(ALWAYS)('always-rejected %s at top level ⇒ schema', (key) => {
    expect(field('transactions.add', { ...ADD, [key]: 1 })).toBe(key);
  });

  it.each(ALWAYS)('always-rejected %s nested ⇒ schema', (key) => {
    expect(
      field('transactions.add', { ...ADD, splits: [{ categoryId: 2, outflow: 12_500, [key]: 1 }] })
    ).toBe(`splits.0.${key}`);
    expect(
      field('rules.create', {
        input: {
          name: 'r',
          conditions: [{ field: 'memo', operator: 'equals', value: { [key]: 1 } }],
          actions: [],
        },
      })
    ).toBe(`input.conditions.0.value.${key}`);
  });

  it.each([
    ['transactions.add', { ...ADD, id: 5 }, 'id'],
    ['categories.create', { parentId: 1, name: 'c', id: 5 }, 'id'],
    ['categoryGroups.create', { name: 'g', id: 5 }, 'id'],
    ['accounts.create', { name: 'a', type: 'checking', currency: 'EUR', id: 5 }, 'id'],
    [
      'recurring.create',
      { input: { accountId: 1, name: 'r', amount: 1, direction: 'outflow', id: 5 } },
      'input.id',
    ],
    [
      'transactions.addTransfer',
      {
        source: { accountId: 1, date: '2026-11-26', outflow: 1, id: 5 },
        destination: { accountId: 2, date: '2026-11-26', inflow: 1 },
      },
      'source.id',
    ],
    [
      'transactions.addTransfer',
      {
        source: { accountId: 1, date: '2026-11-26', outflow: 1 },
        destination: { accountId: 2, date: '2026-11-26', inflow: 1, id: 5 },
      },
      'destination.id',
    ],
  ])('create op %s rejects a caller id', (op, args, f) => {
    expect(field(op, args)).toBe(f);
  });

  it('transactions.add: empty transferId ok, non-empty ⇒ schema', () => {
    expect(v('transactions.add', { ...ADD, transferId: '' }).transferId).toBe('');
    expect(field('transactions.add', { ...ADD, transferId: 'tr-1' })).toBe('transferId');
  });

  it('addTransfer with transferId ⇒ schema', () => {
    const legs = {
      source: { accountId: 1, date: '2026-11-26', outflow: 1 },
      destination: { accountId: 2, date: '2026-11-26', inflow: 1 },
    };
    expect(v('transactions.addTransfer', legs)).toEqual({ ...legs, budgetId: 7 });
    expect(field('transactions.addTransfer', { ...legs, transferId: 'x' })).toBe('transferId');
    expect(field('transactions.addTransfer', { ...legs, transferId: '' })).toBe('transferId');
  });

  it("updateColumn columnName 'cleared' ⇒ schema", () => {
    expect(
      field('transactions.updateColumn', { id: 1, columnName: 'cleared', newValue: true })
    ).toBe('columnName');
    expect(
      field('transactions.updateColumn', { id: 1, columnName: 'Cleared', newValue: true })
    ).toBe('columnName');
  });

  it("updateColumn 'CategoryID' normalised and accepted; integer newValue", () => {
    expect(
      v('transactions.updateColumn', { id: 1, columnName: 'CategoryID', newValue: 3 })
    ).toEqual({ id: 1, columnName: 'CategoryID', newValue: 3 });
    expect(
      v('transactions.updateColumn', { id: 1, columnName: 'category_id', newValue: 3 }).columnName
    ).toBe('CategoryID');
    expect(
      v('transactions.updateColumn', { id: 1, columnName: 'date', newValue: '2026-11-01' })
        .columnName
    ).toBe('Date');
    expect(
      field('transactions.updateColumn', { id: 1, columnName: 'categoryid', newValue: '3' })
    ).toBe('newValue');
    expect(
      field('transactions.updateColumn', { id: 1, columnName: 'OutflowConverted', newValue: 1.5 })
    ).toBe('newValue');
    expect(
      field('transactions.updateColumn', { id: 1, columnName: 'Date', newValue: '2026-02-30' })
    ).toBe('newValue');
    expect(
      field('transactions.updateColumn', { id: 1, columnName: 'Memo', newValue: 'x', budgetId: 7 })
    ).toBe('budgetId');
  });

  it("updateColumn 'AccountID' normalised and accepted; account id newValue", () => {
    expect(
      v('transactions.updateColumn', { id: 1, columnName: 'account_id', newValue: 4 })
    ).toEqual({ id: 1, columnName: 'AccountID', newValue: 4 });
    expect(
      field('transactions.updateColumn', { id: 1, columnName: 'accountid', newValue: 0 })
    ).toBe('newValue');
    expect(
      field('transactions.updateColumn', { id: 1, columnName: 'AccountID', newValue: '4' })
    ).toBe('newValue');
  });

  it("accounts.update with type ⇒ schema; copy has type '' and currency ''", () => {
    expect(field('accounts.update', { id: 1, name: 'n', type: 'savings' })).toBe('type');
    for (const k of [
      'currency',
      'metadata',
      'onBudget',
      'linked_category_id',
      'cc_payment_category_id',
      'debt_total',
      'paid_so_far',
    ]) {
      expect(field('accounts.update', { id: 1, name: 'n', [k]: 1 })).toBe(k);
    }
    expect(v('accounts.update', { id: 1, name: 'n' })).toEqual({
      id: 1,
      name: 'n',
      type: '',
      currency: '',
    });
  });

  it('setCleared with two ids ⇒ schema', () => {
    expect(v('transactions.setCleared', { ids: [1], cleared: true })).toEqual({
      ids: [1],
      cleared: true,
    });
    expect(field('transactions.setCleared', { ids: [1, 2], cleared: true })).toBe('ids');
    expect(field('transactions.setCleared', { ids: [], cleared: true })).toBe('ids');
    expect(field('transactions.setCleared', { cleared: true })).toBe('ids');
  });

  it('rules.create / rules.update continuous ⇒ schema', () => {
    const input = { name: 'r', conditions: [], actions: [], mode: 'continuous' };
    expect(field('rules.create', { input })).toBe('input.mode');
    expect(field('rules.update', { id: 1, patch: { mode: 'continuous' } })).toBe('patch.mode');
    expect(v('rules.create', { input: { ...input, mode: 'one_time' } }).input).toMatchObject({
      budgetId: 7,
      mode: 'one_time',
    });
    // core createRule defaults a missing mode to 'continuous' (core rules/index.ts:465): mode is required.
    expect(field('rules.create', { input: { name: 'r', conditions: [], actions: [] } })).toBe(
      'input.mode'
    );
  });

  it('rules.execute 501 ids ⇒ schema; empty ⇒ schema', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    expect(
      v('rules.execute', { ruleId: 1, options: { transactionIds: ids(500) } }).options
    ).toEqual({ transactionIds: ids(500) });
    expect(field('rules.execute', { ruleId: 1, options: { transactionIds: ids(501) } })).toBe(
      'options.transactionIds'
    );
    expect(field('rules.execute', { ruleId: 1, options: { transactionIds: [] } })).toBe(
      'options.transactionIds'
    );
    expect(field('rules.execute', { ruleId: 1, options: {} })).toBe('options.transactionIds');
    expect(field('rules.execute', { ruleId: 1 })).toBe('options');
    expect(
      field('rules.execute', { ruleId: 1, options: { transactionIds: [1], trigger: 'continuous' } })
    ).toBe('options.trigger');
  });

  it.each([12.5, '12500', -1, 2 ** 53, NaN, null])(
    'outflow %j ⇒ schema naming outflow',
    (outflow) => {
      expect(field('transactions.add', { ...ADD, outflow })).toBe('outflow');
    }
  );

  it.each([
    ['transactions.add', { ...ADD, splits: [{ categoryId: 2, inflow: -5 }] }, 'splits.0.inflow'],
    [
      'transactions.add',
      { ...ADD, splits: [{ categoryId: 2, outflow: 1, receivedAmount: 0.5 }] },
      'splits.0.receivedAmount',
    ],
    ['transactions.saveSplits', { transactionId: 1, amount: { outflow: 1.5 } }, 'amount.outflow'],
    [
      'transactions.saveSplits',
      { transactionId: 1, splits: [{ category_id: 2, outflow: '1' }] },
      'splits.0.outflow',
    ],
    [
      'transactions.addTransfer',
      {
        source: { accountId: 1, date: '2026-11-26', outflow: -1 },
        destination: { accountId: 2, date: '2026-11-26' },
      },
      'source.outflow',
    ],
    [
      'transactions.updateColumn',
      { id: 1, columnName: 'inflowconverted', newValue: -1 },
      'newValue',
    ],
  ])('%s amount guard ⇒ %s', (op, args, f) => {
    expect(field(op, args)).toBe(f);
  });

  it.each(['2026-1-01', '26-11-01', '2026-11-26T10:00:00', '2026-13-01', 20261126])(
    'date %j ⇒ schema',
    (date) => {
      expect(field('transactions.add', { ...ADD, date })).toBe('date');
    }
  );

  it('saveSplits rejects PascalCase / pair / original / order keys and exactAmount', () => {
    for (const k of [
      'CategoryID',
      'PairID',
      'pair_id',
      'inflow_original',
      'outflow_original',
      'order_index',
      'received_amount',
    ]) {
      expect(
        field('transactions.saveSplits', {
          transactionId: 1,
          splits: [{ category_id: 2, outflow: 1, [k]: 1 }],
        })
      ).toBe(`splits.0.${k}`);
    }
    expect(field('transactions.saveSplits', { transactionId: 1, exactAmount: {} })).toBe(
      'exactAmount'
    );
  });

  it('budgetId forced on nested paths', () => {
    const r = v('recurring.create', {
      input: {
        budgetId: 99,
        accountId: 1,
        name: 'r',
        amount: 100,
        direction: 'outflow',
        schedule: { startDate: '2026-12-01', intervalUnit: 'month' },
      },
    });
    expect((r.input as { budgetId: number }).budgetId).toBe(7);
    const b = v('monthlyBudgets.batchUpsertAssignments', {
      assignments: [
        { categoryId: 1, amount: 10, month: '2026-11', budgetId: 99 },
        { categoryId: 2, amount: 20, month: '2026-11' },
      ],
    });
    expect((b.assignments as { budgetId: number }[]).map((a) => a.budgetId)).toEqual([7, 7]);
    // splits carry no budgetId (key set): sending one is an unknown key.
    expect(
      field('transactions.add', {
        ...ADD,
        splits: [{ categoryId: 2, outflow: 12_500, budgetId: 99 }],
      })
    ).toBe('splits.0.budgetId');
  });

  it('payees.rename rejects newPayeeId; budgetId forced', () => {
    expect(v('payees.rename', { oldName: 'a', newName: 'b' })).toEqual({
      oldName: 'a',
      newName: 'b',
      budgetId: 7,
    });
    expect(field('payees.rename', { oldName: 'a', newName: 'b', newPayeeId: 3 })).toBe(
      'newPayeeId'
    );
  });

  it('unknown op ⇒ schema', () => {
    expect(field('transactions.import', {})).toBe('op');
  });

  it('coverage guard: every allowed/destructive op has a schema entry', () => {
    const missing = [...OP_POLICY.allowed, ...OP_POLICY.destructive].filter(
      (op) => !(op in SCHEMAS)
    );
    expect(missing).toEqual([]);
    const extra = Object.keys(SCHEMAS).filter(
      (op) => !OP_POLICY.allowed.includes(op) && !OP_POLICY.destructive.includes(op)
    );
    expect(extra).toEqual([]);
  });
});

/** One rejecting row per argument guard. */
describe('argument-guard completeness', () => {
  const LEG = { accountId: 1, date: '2026-11-26', outflow: 1 };
  const DEST = { accountId: 2, date: '2026-11-26', inflow: 1 };
  const TWO_LEGS = { source: LEG, destination: DEST };
  const rows: { guard: string; op: string; args: unknown; field: string }[] = [
    // always rejected keys
    ...ALWAYS.map((k) => ({
      guard: `always-rejected ${k}`,
      op: 'transactions.add',
      args: { ...ADD, [k]: 1 },
      field: k,
    })),
    // create ops reject a caller id
    {
      guard: 'create id: transactions.add',
      op: 'transactions.add',
      args: { ...ADD, id: 5 },
      field: 'id',
    },
    {
      guard: 'create id: categories.create',
      op: 'categories.create',
      args: { parentId: 1, name: 'c', id: 5 },
      field: 'id',
    },
    {
      guard: 'create id: categoryGroups.create',
      op: 'categoryGroups.create',
      args: { name: 'g', id: 5 },
      field: 'id',
    },
    {
      guard: 'create id: accounts.create',
      op: 'accounts.create',
      args: { name: 'a', type: 'checking', currency: 'EUR', id: 5 },
      field: 'id',
    },
    {
      guard: 'create id: recurring.create input.id',
      op: 'recurring.create',
      args: { input: { accountId: 1, name: 'r', amount: 1, direction: 'outflow', id: 5 } },
      field: 'input.id',
    },
    {
      guard: 'create id: addTransfer source.id',
      op: 'transactions.addTransfer',
      args: { source: { ...LEG, id: 5 }, destination: DEST },
      field: 'source.id',
    },
    {
      guard: 'create id: addTransfer destination.id',
      op: 'transactions.addTransfer',
      args: { source: LEG, destination: { ...DEST, id: 5 } },
      field: 'destination.id',
    },
    // transferId
    {
      guard: 'add non-empty transferId',
      op: 'transactions.add',
      args: { ...ADD, transferId: 'tr-1' },
      field: 'transferId',
    },
    {
      guard: 'addTransfer transferId is generated',
      op: 'transactions.addTransfer',
      args: { ...TWO_LEGS, transferId: 'x' },
      field: 'transferId',
    },
    // updateColumn column / values
    {
      guard: 'updateColumn cleared column',
      op: 'transactions.updateColumn',
      args: { id: 1, columnName: 'cleared', newValue: true },
      field: 'columnName',
    },
    {
      guard: 'updateColumn column outside the allowlist',
      op: 'transactions.updateColumn',
      args: { id: 1, columnName: 'exchangerate', newValue: 2 },
      field: 'columnName',
    },
    {
      guard: 'updateColumn missing column',
      op: 'transactions.updateColumn',
      args: { id: 1, newValue: 2 },
      field: 'columnName',
    },
    {
      guard: 'updateColumn non-integer id-column value',
      op: 'transactions.updateColumn',
      args: { id: 1, columnName: 'categoryid', newValue: '3' },
      field: 'newValue',
    },
    {
      guard: 'updateColumn non-positive id-column value',
      op: 'transactions.updateColumn',
      args: { id: 1, columnName: 'categoryid', newValue: 0 },
      field: 'newValue',
    },
    {
      guard: 'updateColumn fractional amount value',
      op: 'transactions.updateColumn',
      args: { id: 1, columnName: 'outflowconverted', newValue: 1.5 },
      field: 'newValue',
    },
    {
      guard: 'updateColumn bad date value',
      op: 'transactions.updateColumn',
      args: { id: 1, columnName: 'date', newValue: '2026-02-30' },
      field: 'newValue',
    },
    {
      guard: 'updateColumn extra key',
      op: 'transactions.updateColumn',
      args: { id: 1, columnName: 'memo', newValue: 'x', exchangeRateOverride: 2 },
      field: 'exchangeRateOverride',
    },
    // saveSplits keys
    ...['exactAmount'].map((k) => ({
      guard: `saveSplits ${k}`,
      op: 'transactions.saveSplits',
      args: { transactionId: 1, [k]: {} },
      field: k,
    })),
    ...[
      'CategoryID',
      'PairID',
      'pair_id',
      'inflow_original',
      'outflow_original',
      'order_index',
    ].map((k) => ({
      guard: `saveSplits line ${k}`,
      op: 'transactions.saveSplits',
      args: { transactionId: 1, splits: [{ category_id: 2, outflow: 1, [k]: 1 }] },
      field: `splits.0.${k}`,
    })),
    // accounts.update: name only
    ...[
      'type',
      'currency',
      'metadata',
      'onBudget',
      'linked_category_id',
      'cc_payment_category_id',
      'debt_total',
      'paid_so_far',
    ].map((k) => ({
      guard: `accounts.update ${k}`,
      op: 'accounts.update',
      args: { id: 1, name: 'n', [k]: 1 },
      field: k,
    })),
    // setCleared arity
    {
      guard: 'setCleared two ids',
      op: 'transactions.setCleared',
      args: { ids: [1, 2], cleared: true },
      field: 'ids',
    },
    {
      guard: 'setCleared no ids',
      op: 'transactions.setCleared',
      args: { ids: [], cleared: true },
      field: 'ids',
    },
    // rules mode
    {
      guard: 'rules.create continuous',
      op: 'rules.create',
      args: { input: { name: 'r', conditions: [], actions: [], mode: 'continuous' } },
      field: 'input.mode',
    },
    {
      guard: 'rules.create mode omitted',
      op: 'rules.create',
      args: { input: { name: 'r', conditions: [], actions: [] } },
      field: 'input.mode',
    },
    {
      guard: 'rules.update continuous',
      op: 'rules.update',
      args: { id: 1, patch: { mode: 'continuous' } },
      field: 'patch.mode',
    },
    // rules.execute bounds
    {
      guard: 'rules.execute empty transactionIds',
      op: 'rules.execute',
      args: { ruleId: 1, options: { transactionIds: [] } },
      field: 'options.transactionIds',
    },
    {
      guard: 'rules.execute 501 transactionIds',
      op: 'rules.execute',
      args: {
        ruleId: 1,
        options: { transactionIds: Array.from({ length: 501 }, (_, i) => i + 1) },
      },
      field: 'options.transactionIds',
    },
    {
      guard: 'rules.execute no options',
      op: 'rules.execute',
      args: { ruleId: 1 },
      field: 'options',
    },
    {
      guard: 'rules.execute continuous trigger',
      op: 'rules.execute',
      args: { ruleId: 1, options: { transactionIds: [1], trigger: 'continuous' } },
      field: 'options.trigger',
    },
    // required by core: assertTransactionDate throws in apply on a missing date (core utils/date.ts:75; seen in production as an exit 76)
    {
      guard: 'transactions.add date omitted',
      op: 'transactions.add',
      args: (({ date: _d, ...a }) => a)(ADD),
      field: 'date',
    },
    {
      guard: 'addTransfer source.date omitted',
      op: 'transactions.addTransfer',
      args: { source: { accountId: 1, outflow: 1 }, destination: DEST },
      field: 'source.date',
    },
    {
      guard: 'addTransfer destination.date omitted',
      op: 'transactions.addTransfer',
      args: { source: LEG, destination: { accountId: 2, inflow: 1 } },
      field: 'destination.date',
    },
    // misc closed-set guards
    {
      guard: 'payees.rename newPayeeId',
      op: 'payees.rename',
      args: { oldName: 'a', newName: 'b', newPayeeId: 3 },
      field: 'newPayeeId',
    },
    { guard: 'unknown key', op: 'transactions.add', args: { ...ADD, bogus: 1 }, field: 'bogus' },
    { guard: 'unlisted op', op: 'transactions.import', args: {}, field: 'op' },
  ];

  // Ownership: every id reference is a positive integer here; its budget is checked in ownership.test.ts per kind.
  const refs: [RefKind, string, unknown, string][] = [
    ['tx', 'transactions.delete', { id: 0 }, 'id'],
    ['account', 'accounts.setArchived', { id: 0, archived: true }, 'id'],
    ['category', 'categories.updateName', { id: 0, name: 'n' }, 'id'],
    ['group', 'categoryGroups.update', { id: 0, name: 'n' }, 'id'],
    ['label', 'transactions.add', { ...ADD, labelId: 0 }, 'labelId'],
    ['recurring', 'recurring.update', { id: 0, patch: {} }, 'id'],
    ['rule', 'rules.execute', { ruleId: 0, options: { transactionIds: [1] } }, 'ruleId'],
    ['budget', 'budgets.delete', { id: 0 }, 'id'],
  ];
  rows.push(
    ...refs.map(([k, op, args, f]) => ({ guard: `id reference kind ${k}`, op, args, field: f }))
  );
  rows.push(
    {
      guard: 'ref parentId',
      op: 'categories.create',
      args: { parentId: 0, name: 'c' },
      field: 'parentId',
    },
    {
      guard: 'ref newGroupId',
      op: 'categories.moveToNewGroup',
      args: { categoryId: 1, newGroupId: 0 },
      field: 'newGroupId',
    },
    {
      guard: 'ref transactionId',
      op: 'transactions.saveSplits',
      args: { transactionId: 0 },
      field: 'transactionId',
    },
    {
      guard: 'ref source.accountId',
      op: 'transactions.addTransfer',
      args: { source: { ...LEG, accountId: 0 }, destination: DEST },
      field: 'source.accountId',
    },
    {
      guard: 'ref destination.accountId',
      op: 'transactions.addTransfer',
      args: { source: LEG, destination: { ...DEST, accountId: 0 } },
      field: 'destination.accountId',
    },
    {
      guard: 'ref toAccountId',
      op: 'recurring.create',
      args: { input: { accountId: 1, toAccountId: 0, name: 'r', amount: 1, direction: 'outflow' } },
      field: 'input.toAccountId',
    },
    {
      guard: 'ref recurring patch.categoryId',
      op: 'recurring.update',
      args: { id: 1, patch: { categoryId: 0 } },
      field: 'patch.categoryId',
    },
    {
      guard: 'ref split categoryId',
      op: 'transactions.add',
      args: { ...ADD, splits: [{ categoryId: 0, outflow: 1 }] },
      field: 'splits.0.categoryId',
    },
    {
      guard: 'ref split transferAccountId',
      op: 'transactions.add',
      args: { ...ADD, splits: [{ transferAccountId: 0, outflow: 1 }] },
      field: 'splits.0.transferAccountId',
    },
    {
      guard: 'ref updateColumn newValue',
      op: 'transactions.updateColumn',
      args: { id: 1, columnName: 'categoryid', newValue: 0 },
      field: 'newValue',
    },
    {
      guard: 'ref rule action payload id',
      op: 'rules.create',
      args: {
        input: {
          name: 'r',
          mode: 'one_time',
          conditions: [],
          actions: [{ type: 'category.set', payload: { categoryId: 0 } }],
        },
      },
      field: 'input.actions.0.payload.categoryId',
    }
  );

  it.each(rows)('$guard ($op) ⇒ schema $field', ({ op, args, field: f }) => {
    expect(field(op, args)).toBe(f);
  });

  it('every ownership reference kind has a row', () => {
    const kinds: RefKind[] = [
      'tx',
      'account',
      'category',
      'group',
      'label',
      'recurring',
      'rule',
      'budget',
    ];
    expect(refs.map((r) => r[0]).sort()).toEqual([...kinds].sort());
  });
});

// Hand-written from each op's execute/prepare in op-code-registry/domains/* at the pin. A key the schema
// accepts that the op does not read would be a silently ignored (or worse, misapplied) argument.
const TX_ADD_READS = [
  'accountId',
  'budgetId',
  'categoryId',
  'cleared',
  'date',
  'id',
  'inflow',
  'labelId',
  'memo',
  'outflow',
  'payee',
  'splits',
  'time',
  'transferId',
];
const READS: Record<string, string[]> = {
  'transactions.add': TX_ADD_READS,
  'transactions.addTransfer': ['budgetId', 'destination', 'source', 'time', 'transferId'],
  'transactions.updateColumn': ['columnName', 'id', 'newValue'],
  'transactions.delete': ['id'],
  'transactions.setCleared': ['cleared', 'ids'],
  'transactions.saveSplits': ['amount', 'splits', 'transactionId'],
  'monthlyBudgets.upsertAssignment': ['amount', 'budgetId', 'categoryId', 'month'],
  'categories.create': ['budgetId', 'fundingPriority', 'name', 'note', 'parentId'],
  'categories.updateName': ['id', 'name'],
  'categoryGroups.create': ['budgetId', 'name'],
  'categoryGroups.update': ['id', 'name'],
  'categories.moveToNewGroup': ['categoryId', 'newGroupId'],
  'accounts.create': [
    'balance',
    'budgetId',
    'currency',
    'initialBalanceDate',
    'metadata',
    'name',
    'onBudget',
    'type',
  ],
  'accounts.update': ['currency', 'id', 'name', 'type'],
  'accounts.setArchived': ['archived', 'id'],
  'payees.add': ['budgetId', 'name'],
  'recurring.create': ['input'],
  'recurring.update': ['id', 'patch'],
  'budgets.delete': ['id'],
  'accounts.delete': ['budgetId', 'id'],
  'transactions.deleteBatch': ['ids'],
  'transactions.batchEdit': ['edits'],
  'transactions.reassign': ['newCategoryId', 'oldCategoryId'],
  'transactions.reconcile': ['accountId', 'reconcileDate'],
  'transactions.deleteByRef': ['messageId'],
  'payees.rename': ['budgetId', 'newName', 'oldName'],
  'payees.deleteMany': ['budgetId', 'names'],
  'payees.removeUnused': ['budgetId', 'ids'],
  'categories.deleteAndReassign': ['id', 'reassignTo'],
  'categoryGroups.delete': ['id'],
  'categoryGroups.deleteAndReassign': ['id', 'reassignTo'],
  'monthlyBudgets.batchUpsertAssignments': ['assignments'],
  'rules.create': ['input'],
  'rules.update': ['id', 'patch'],
  'rules.execute': ['options', 'ruleId'],
};

describe('accepted keys ⊆ keys the op reads', () => {
  it('READS covers exactly the SCHEMAS ops', () => {
    expect(Object.keys(READS).sort()).toEqual(Object.keys(SCHEMAS).sort());
  });

  it.each(Object.keys(READS))('%s', (op) => {
    // updateColumn's shape depends on the column; any allowed one has the same top-level keys.
    const shape = shapeOf(op, { columnName: 'memo' });
    const accepted = Object.keys(shape).map((k) => k.replace(/!$/, ''));
    expect(accepted.filter((k) => !READS[op]!.includes(k))).toEqual([]);
  });
});
