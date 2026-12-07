// Per-op argument schemas: a closed accepted-key set per allowed/destructive op, read off each
// op's `execute`/`prepare` at the pin (paths below are under packages/ops/src/op-code-registry).
// Every accepted write is a mutation every device replays, so anything not listed here is refused.

/** Columns `transactions.updateColumn` may touch (not `cleared`). */
export const UPDATE_COLUMN_ALLOWED = [
  'outflowconverted',
  'inflowconverted',
  'outflownative',
  'inflownative',
  'categoryid',
  'memo',
  'date',
  'payee',
  'accountid',
] as const;

export class SchemaError extends Error {
  constructor(
    readonly field: string,
    message = `invalid argument: ${field}`
  ) {
    super(message);
    this.name = 'SchemaError';
  }
}

export type RefKind =
  'tx' | 'account' | 'category' | 'group' | 'label' | 'recurring' | 'rule' | 'budget';

/**
 * A field's schema. Strings: `str` · `bool` · `num` (finite) · `int` (safe integer, any sign) · `amount`
 * (safe integer ≥ 0, milliunits) · `date` (YYYY-MM-DD, real day) · `month` (YYYY-MM) · `budgetId` (forced
 * to the configured budget) · `any`. A trailing `?` also accepts null. Objects: an id reference, a nested
 * shape, an array, an enum, or a schema chosen from the value itself (`by`).
 */
export type Field =
  | 'str'
  | 'str?'
  | 'bool'
  | 'num'
  | 'int'
  | 'int?'
  | 'amount'
  | 'date'
  | 'date?'
  | 'month'
  | 'budgetId'
  | 'any'
  | { id: RefKind; null?: true }
  | { obj: Shape; null?: true }
  | { arr: Field; min?: number; max?: number; null?: true }
  | { oneOf: readonly unknown[] }
  | { by: (value: unknown) => Field };
/** Keys ending in `!` are required. */
export type Shape = Record<string, Field>;

export interface OpSchema {
  shape: Shape | ((args: Record<string, unknown>) => Shape);
  /** Rewrites the validated copy (canonical names, values core must receive). */
  post?: (out: Record<string, unknown>) => Record<string, unknown>;
}

/** Rejected at any depth: they would backdate, re-key or re-price the op on every device. */
const ALWAYS_REJECTED = new Set([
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
]);

const id = (kind: RefKind): Field => ({ id: kind });
const idOrNull = (kind: RefKind): Field => ({ id: kind, null: true });
/** Refuses an object failing `ok` (a rule across two of its fields) at its own path, else validates `shape`. */
const when = (ok: (o: Record<string, unknown>) => boolean, shape: Shape): Field => ({
  by: (v) => (isObj(v) && !ok(v) ? { oneOf: [] } : { obj: shape }),
});
const given = (v: unknown) => v !== undefined && v !== null;
const positive = (v: unknown) => Number(v ?? 0) > 0;
// A split line names a category or a transfer account (both only on add/saveSplits: a transfer to an off-budget
// account spent in a category); recurring lines name exactly one, with exactly one of inflow/outflow.
// Core throws on these in apply, a 76 (test/schemas.runtime.test.ts).
const oneOrBoth = (a: string, b: string) => (o: Record<string, unknown>) =>
  given(o[a]) || given(o[b]);
const recurringLine = (o: Record<string, unknown>) =>
  given(o.categoryId) !== given(o.transferAccountId) && positive(o.inflow) !== positive(o.outflow);

// transactions.ts:581-612 addTransactionFromArgs (one row); accepted key set. Required (`!`) where core throws
// in apply on a missing field, a 76 rebuild for what is a 422 (test/schemas.runtime.test.ts): date
// (core utils/date.ts:75 assertTransactionDate), accountId (sql.js refuses to bind undefined).
const TX_LEG: Shape = {
  'accountId!': id('account'),
  categoryId: idOrNull('category'),
  'date!': 'date',
  time: 'str',
  inflow: 'amount',
  outflow: 'amount',
  memo: 'str',
  payee: 'str',
  labelId: idOrNull('label'),
  cleared: 'bool',
};
// transactions.ts:620-671 normalizePushSplits + shared.ts:59-62 readReceivedAmount; accepted key set.
const ADD_SPLIT: Shape = {
  categoryId: idOrNull('category'),
  transferAccountId: idOrNull('account'),
  memo: 'str',
  payee: 'str',
  inflow: 'amount',
  outflow: 'amount',
  receivedAmount: 'amount',
};
// shared.ts:125-146 normalizeSplitLines, snake_case only (PascalCase/pair/original/order rejected).
const SAVE_SPLIT: Shape = {
  category_id: idOrNull('category'),
  transfer_account_id: idOrNull('account'),
  memo: 'str',
  payee: 'str',
  inflow: 'amount',
  outflow: 'amount',
};
// core services/recurring/types.ts:33-41 RecurringSplitLine
const RECURRING_SPLIT: Shape = {
  categoryId: idOrNull('category'),
  transferAccountId: idOrNull('account'),
  memo: 'str',
  payee: 'str',
  inflow: 'amount',
  outflow: 'amount',
};
// core services/recurring/types.ts:8-26 RecurringSchedule; startDate required (core recurring/index.ts:282).
const SCHEDULE: Shape = {
  'startDate!': 'date',
  intervalUnit: { oneOf: ['day', 'week', 'month', 'year'] },
  intervalCount: 'int',
  endDate: 'date?',
  occurrenceCount: 'int?',
  metadata: {
    obj: { anchorDay: 'int', anchorMonth: 'int', weekday: 'int', weekdays: { arr: 'int' } },
  },
};
// A patch's schedule replaces the whole series (core recurring/index.ts:772-777): an omitted key falls back to
// monthly ×1 / no end / derived anchors and scheduled occurrences are dropped, so on update every key is sent.
const SCHEDULE_FULL: Shape = {
  'startDate!': 'date',
  'intervalUnit!': SCHEDULE.intervalUnit!,
  'intervalCount!': 'int',
  'endDate!': 'date?',
  'occurrenceCount!': 'int?',
  'metadata!': SCHEDULE.metadata!,
};
// core services/recurring/types.ts:102-115 UpdateRecurringTransactionInput (create overrides schedule)
const RECURRING_PATCH: Shape = {
  accountId: id('account'),
  toAccountId: idOrNull('account'),
  categoryId: idOrNull('category'),
  splits: { arr: when(recurringLine, RECURRING_SPLIT), null: true },
  name: 'str',
  memo: 'str',
  amount: 'amount',
  direction: { oneOf: ['inflow', 'outflow'] },
  schedule: { obj: SCHEDULE_FULL },
  notifyDaysBefore: 'int',
  active: 'bool',
};

// core services/rules/index.ts:40-49 RuleCondition; an `account` condition's value is an account id.
const CONDITION: Field = {
  by: (c) => ({
    obj: {
      'field!': { oneOf: ['memo', 'amount', 'account', 'payee'] },
      'operator!': 'str',
      'value!': (c as { field?: unknown } | null)?.field === 'account' ? id('account') : 'any',
      options: { obj: { caseSensitive: 'bool' } },
      join: { oneOf: ['and', 'or'] },
    },
  }),
};
// core services/rules/index.ts:51-142 RuleAction payloads; ids applied with no budget check (index.ts:1657-1700).
// Keys required: core stores a rule without them, then each run fails (index.ts:1615-1724) or, for label.set,
// clears the label (:1735); a one_time rule is consumed anyway. labelId: null clears on purpose.
const ACTION_PAYLOAD: Record<string, Shape> = {
  'memo.remove_regex': { 'pattern!': 'str', flags: 'str' },
  'memo.set': { 'memo!': 'str' },
  'category.set': { 'categoryId!': id('category') },
  'payee.set': { 'payee!': 'str' },
  'amount.set': { 'amount!': 'int' },
  'amount.adjust_value': { 'delta!': 'int' },
  'amount.adjust_percent': { 'percent!': 'num' },
  'account.set': { 'accountId!': id('account') },
  'label.set': { 'labelId!': idOrNull('label') },
};
const ACTION: Field = {
  by: (a) => ({
    obj: {
      'type!': { oneOf: Object.keys(ACTION_PAYLOAD) },
      'payload!': { obj: ACTION_PAYLOAD[String((a as { type?: unknown } | null)?.type)] ?? {} },
    },
  }),
};
// core services/rules/index.ts:185-207 CreateRuleInput / UpdateRuleInput; continuous rules are refused (the headless never runs them).
const RULE_MODE: Field = { oneOf: ['one_time', 'autofill'] };
const RULE_FIELDS: Shape = {
  name: 'str',
  description: 'str',
  conditions: { arr: CONDITION },
  actions: { arr: ACTION },
  mode: RULE_MODE,
  enabled: 'bool',
  runOrder: 'int',
};
const { mode: _optionalMode, ...RULE_FIELDS_NO_MODE } = RULE_FIELDS;

/** updateColumn: core normalises like this (core transactions/index.ts:2440; registry transactions.ts:1076). */
const normaliseColumn = (name: unknown) =>
  String(name ?? '')
    .toLowerCase()
    .replace(/_/g, '');
/** The web app's spelling, sent on: core's undated-date hint matches `'Date'` (core transactions/index.ts:853). */
const COLUMN_NAME: Record<(typeof UPDATE_COLUMN_ALLOWED)[number], string> = {
  outflowconverted: 'OutflowConverted',
  inflowconverted: 'InflowConverted',
  outflownative: 'OutflowNative',
  inflownative: 'InflowNative',
  categoryid: 'CategoryID',
  memo: 'Memo',
  date: 'Date',
  payee: 'Payee',
  accountid: 'AccountID',
};
const COLUMN_VALUE: Record<string, Field> = {
  outflowconverted: 'amount',
  inflowconverted: 'amount',
  outflownative: 'amount',
  inflownative: 'amount',
  categoryid: id('category'),
  memo: 'str',
  date: 'date',
  payee: 'str',
  accountid: id('account'),
};

export const SCHEMAS: Record<string, OpSchema> = {
  // domains/transactions.ts:711-780 (+ addTransactionFromArgs :581); key set verbatim. transferId only empty.
  'transactions.add': {
    shape: {
      ...TX_LEG,
      budgetId: 'budgetId',
      splits: { arr: when(oneOrBoth('categoryId', 'transferAccountId'), ADD_SPLIT), min: 1 },
      transferId: { oneOf: ['', null] },
    },
  },
  // domains/transactions.ts:825-857: top-level budgetId/time, legs through addTransactionFromArgs.
  // transferId is generated by the headless (stored in `generated`), never the caller's.
  'transactions.addTransfer': {
    shape: {
      budgetId: 'budgetId',
      time: 'str',
      'source!': { obj: TX_LEG },
      'destination!': { obj: TX_LEG },
    },
  },
  // domains/transactions.ts:1074-1090; {id, columnName, newValue}.
  'transactions.updateColumn': {
    shape: (args) => {
      const column = normaliseColumn(args.columnName);
      if (!(UPDATE_COLUMN_ALLOWED as readonly string[]).includes(column))
        throw new SchemaError('columnName');
      return { 'id!': id('tx'), 'columnName!': 'str', 'newValue!': COLUMN_VALUE[column]! };
    },
    post: (out) => ({
      ...out,
      columnName: COLUMN_NAME[normaliseColumn(out.columnName) as keyof typeof COLUMN_NAME],
    }),
  },
  // domains/transactions.ts:1176-1185
  'transactions.delete': { shape: { 'id!': id('tx') } },
  // domains/transactions.ts:1590-1597; exactly one id.
  'transactions.setCleared': {
    shape: { 'ids!': { arr: id('tx'), min: 1, max: 1 }, 'cleared!': 'bool' },
  },
  // domains/transactions.ts:1327-1342; key set verbatim (exactAmount rejected). splits required: an omitted one
  // deletes every line (registry shared.ts:128 `|| []`), `[]` removes them on purpose; an amount without
  // inflow/outflow sets the total to 0 (transactions.ts:1335-1336).
  'transactions.saveSplits': {
    shape: {
      'transactionId!': id('tx'),
      amount: when((a) => given(a.inflow) || given(a.outflow), {
        inflow: 'amount',
        outflow: 'amount',
        currency: { oneOf: ['native', 'converted'] },
      }),
      'splits!': { arr: when(oneOrBoth('category_id', 'transfer_account_id'), SAVE_SPLIT) },
    },
  },
  // domains/monthly-budgets.ts:34-42 (amount may be negative: an un-assignment; omitted it writes 0, :38)
  'monthlyBudgets.upsertAssignment': {
    shape: {
      'categoryId!': id('category'),
      'amount!': 'int',
      'month!': 'month',
      budgetId: 'budgetId',
    },
  },
  // domains/categories.ts:219-229 (parentId = group)
  'categories.create': {
    shape: {
      'parentId!': id('group'),
      budgetId: 'budgetId',
      'name!': 'str',
      note: 'str',
      fundingPriority: 'int',
    },
  },
  // domains/categories.ts:248-252
  'categories.updateName': { shape: { 'id!': id('category'), 'name!': 'str' } },
  // domains/categories.ts:131-138
  'categoryGroups.create': { shape: { 'name!': 'str', budgetId: 'budgetId' } },
  // domains/categories.ts:160-163
  'categoryGroups.update': { shape: { 'id!': id('group'), 'name!': 'str' } },
  // domains/categories.ts:376-380
  'categories.moveToNewGroup': {
    shape: { 'categoryId!': id('category'), 'newGroupId!': id('group') },
  },
  // domains/accounts.ts:107-109 + createAccount :43-56. `metadata` refused: its links/debt fields carry ids
  // and amounts core reads unchecked (see accounts.update below).
  'accounts.create': {
    shape: {
      // onBudget required: the registry sends !!undefined = false (accounts.ts:51), skipping core's per-type default
      'name!': 'str',
      budgetId: 'budgetId',
      'type!': 'str',
      'currency!': 'str',
      balance: 'int',
      'onBudget!': 'bool',
      initialBalanceDate: 'date',
    },
  },
  // domains/accounts.ts:147-176; name only, type/currency sent '' (core keeps them, accounts/index.ts:447-449).
  'accounts.update': {
    shape: { 'id!': id('account'), 'name!': 'str' },
    post: (out) => ({ ...out, type: '', currency: '' }),
  },
  // domains/accounts.ts:282-292
  'accounts.setArchived': { shape: { 'id!': id('account'), 'archived!': 'bool' } },
  // domains/payees.ts:41-44; {budgetId, name}.
  'payees.add': { shape: { budgetId: 'budgetId', 'name!': 'str' } },
  // domains/recurring.ts:120-125; {input}; core recurring/types.ts:84-100 (input.id refused).
  // Template-level split rules (transfer, own account, sum) are in ownership.ts: recurring.update needs the DB.
  'recurring.create': {
    shape: {
      'input!': {
        obj: {
          ...RECURRING_PATCH,
          budgetId: 'budgetId',
          'accountId!': id('account'),
          'name!': 'str',
          'amount!': 'amount',
          'direction!': { oneOf: ['inflow', 'outflow'] },
          'schedule!': { obj: SCHEDULE }, // core recurring/index.ts:305
        },
      },
    },
  },
  // domains/recurring.ts:153-160; {id, patch}.
  'recurring.update': { shape: { 'id!': id('recurring'), 'patch!': { obj: RECURRING_PATCH } } },

  // ---- destructive (allowDestructive: true) ----
  // domains/budgets.ts:142-145
  'budgets.delete': { shape: { 'id!': id('budget') } },
  // domains/accounts.ts:315-324 (budgetId read by its undo)
  'accounts.delete': { shape: { 'id!': id('account'), budgetId: 'budgetId' } },
  // domains/transactions.ts:1258-1262
  'transactions.deleteBatch': { shape: { 'ids!': { arr: id('tx'), min: 1 } } },
  // domains/transactions.ts:1356-1371 + core TransactionBatchEdit (transactions/index.ts:123-130)
  'transactions.batchEdit': {
    shape: {
      'edits!': {
        arr: {
          obj: {
            'id!': id('tx'),
            accountId: id('account'),
            categoryId: id('category'),
            payee: 'str?',
            labelId: idOrNull('label'),
          },
        },
        min: 1,
      },
    },
  },
  // domains/transactions.ts:1468-1475
  'transactions.reassign': {
    shape: { 'newCategoryId!': id('category'), 'oldCategoryId!': id('category') },
  },
  // domains/transactions.ts:1485-1491
  'transactions.reconcile': { shape: { 'accountId!': id('account'), reconcileDate: 'date' } },
  // domains/transactions.ts:1244-1253 (the referenced row's budget is checked in ownership.ts)
  'transactions.deleteByRef': { shape: { 'messageId!': 'str' } },
  // domains/payees.ts:56-64. `newPayeeId` refused: it is the redo's explicit id for the entry a rename creates.
  'payees.rename': { shape: { budgetId: 'budgetId', 'oldName!': 'str', 'newName!': 'str' } },
  // domains/payees.ts:118-122
  'payees.deleteMany': { shape: { budgetId: 'budgetId', 'names!': { arr: 'str', min: 1 } } },
  // domains/payees.ts:126-131 (core deletes `WHERE BudgetID = ?`, payee-service.ts:231-246: scoped by budgetId)
  'payees.removeUnused': { shape: { budgetId: 'budgetId', 'ids!': { arr: 'int', min: 1 } } },
  // domains/categories.ts:53-58 + reassignTarget :41-42
  'categories.deleteAndReassign': {
    shape: { 'id!': id('category'), reassignTo: idOrNull('category') },
  },
  // domains/categories.ts:178-191
  'categoryGroups.delete': { shape: { 'id!': id('group') } },
  // domains/categories.ts:61-66 + reassignTarget :41-42
  'categoryGroups.deleteAndReassign': {
    shape: { 'id!': id('group'), reassignTo: idOrNull('category') },
  },
  // domains/monthly-budgets.ts:81-94
  'monthlyBudgets.batchUpsertAssignments': {
    shape: {
      'assignments!': {
        // amount required: core Math.round(undefined) ⇒ NaN ⇒ NOT NULL violation in apply (monthly-budgets/index.ts:557)
        arr: {
          obj: {
            'categoryId!': id('category'),
            'amount!': 'int',
            'month!': 'month',
            budgetId: 'budgetId',
          },
        },
        min: 1,
      },
    },
  },
  // domains/rules.ts:32-35; mode 'continuous' refused.
  'rules.create': {
    shape: {
      'input!': {
        obj: {
          // mode required: core createRule defaults a missing one to 'continuous' (core rules/index.ts:465).
          ...RULE_FIELDS_NO_MODE,
          budgetId: 'budgetId',
          'name!': 'str',
          'mode!': RULE_MODE,
          'conditions!': { arr: CONDITION },
          'actions!': { arr: ACTION },
        },
      },
    },
  },
  // domains/rules.ts:61-64 (patch = UpdateRuleInput)
  'rules.update': {
    shape: {
      'id!': id('rule'),
      'patch!': { obj: { ...RULE_FIELDS, oneTimeConsumed: 'bool', lastRunAt: 'str?' } },
    },
  },
  // domains/rules.ts:137-143; non-empty options.transactionIds, max 500. No continuous trigger.
  'rules.execute': {
    shape: {
      'ruleId!': id('rule'),
      'options!': {
        obj: {
          'transactionIds!': { arr: id('tx'), min: 1, max: 500 },
          trigger: { oneOf: ['manual', 'retroactive'] },
        },
      },
    },
  },
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const isDate = (v: unknown): boolean => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const join = (path: string, key: string | number) => (path ? `${path}.${key}` : String(key));

/** Called for every id reference met while walking validated args. */
export type RefVisitor = (path: string, kind: RefKind, id: number) => void;

/** Validates `v` against `f` at `path`; returns the copy. */
export function walk(
  f: Field,
  v: unknown,
  path: string,
  budgetId: number,
  visit?: RefVisitor
): unknown {
  const fail = () => {
    throw new SchemaError(path);
  };
  if (typeof f === 'string') {
    switch (f) {
      case 'str?':
        if (v === null) return v; // fallthrough
      case 'str':
        return typeof v === 'string' ? v : fail();
      case 'bool':
        return typeof v === 'boolean' ? v : fail();
      case 'num':
        return typeof v === 'number' && Number.isFinite(v) ? v : fail();
      case 'int?':
        if (v === null) return v; // fallthrough
      case 'int':
        return Number.isSafeInteger(v) ? v : fail();
      case 'amount':
        return Number.isSafeInteger(v) && (v as number) >= 0 ? v : fail();
      case 'date?':
        if (v === null) return v; // fallthrough
      case 'date':
        return isDate(v) ? v : fail();
      case 'month':
        return typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : fail();
      case 'budgetId':
        return budgetId;
      case 'any':
        return structuredClone(v);
    }
  }
  if ('by' in f) return walk(f.by(v), v, path, budgetId, visit);
  if ('oneOf' in f) return f.oneOf.includes(v) ? v : fail();
  if (v === null && 'null' in f && f.null) return null;
  if ('id' in f) {
    if (!Number.isSafeInteger(v) || (v as number) <= 0) fail();
    visit?.(path, f.id, v as number);
    return v;
  }
  if ('arr' in f) {
    if (!Array.isArray(v)) fail();
    const a = v as unknown[];
    if (a.length < (f.min ?? 0) || a.length > (f.max ?? Infinity)) fail();
    return a.map((x, i) => walk(f.arr, x, join(path, i), budgetId, visit));
  }
  return walkShape(f.obj, v, path, budgetId, visit);
}

export function walkShape(
  shape: Shape,
  v: unknown,
  path: string,
  budgetId: number,
  visit?: RefVisitor
): Record<string, unknown> {
  if (!isObj(v)) throw new SchemaError(path || 'args');
  const fields = new Map(
    Object.entries(shape).map(([k, f]) => [k.replace(/!$/, ''), { f, req: k.endsWith('!') }])
  );
  // The ownership pass (with a visitor) walks validated copies, where a `post` step may have added keys.
  if (!visit)
    for (const k of Object.keys(v)) if (!fields.has(k)) throw new SchemaError(join(path, k));
  const out: Record<string, unknown> = {};
  for (const [k, { f, req }] of fields) {
    if (v[k] === undefined) {
      if (req) throw new SchemaError(join(path, k));
      if (f === 'budgetId') out[k] = budgetId; // forced even when the caller left it out
      continue;
    }
    out[k] = walk(f, v[k], join(path, k), budgetId, visit);
  }
  return out;
}

function rejectAlways(v: unknown, path: string): void {
  if (Array.isArray(v)) v.forEach((x, i) => rejectAlways(x, join(path, i)));
  else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) {
      if (ALWAYS_REJECTED.has(k)) throw new SchemaError(join(path, k));
      rejectAlways(x, join(path, k));
    }
  }
}

/** Shape of `op` for these args (throws SchemaError('op') for an op with no schema). */
export function shapeOf(op: string, args: Record<string, unknown>): Shape {
  const s = Object.hasOwn(SCHEMAS, op) ? SCHEMAS[op] : undefined;
  if (!s) throw new SchemaError('op', `no argument schema for ${op}`);
  return typeof s.shape === 'function' ? s.shape(args) : s.shape;
}

/** The validated copy of `args`, with `budgetId` forced wherever the op carries one. */
export function validateArgs(
  op: string,
  args: unknown,
  ctx: { budgetId: number }
): Record<string, unknown> {
  if (!isObj(args)) throw new SchemaError('args');
  rejectAlways(args, '');
  const out = walkShape(shapeOf(op, args), args, '', ctx.budgetId);
  return SCHEMAS[op]!.post?.(out) ?? out;
}
