// Required fields pinned to the real runtime: each row's op runs through the op registry (@budgero/ops) on a
// headless sql.js database (real core). With the field the op succeeds; without it the op throws, which in the
// headless happens in apply, a 76 rebuild, so the schema must refuse it first with a 422.
// Origin: transactions.add without date ⇒ ValidationError in apply ⇒ exit 76.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prepareMutationArgs } from '@budgero/ops';
import { installLocalStorageShim } from '../src/platform/storage.js';
import { createHeadlessDatabase, resetLoaderError } from '../src/platform/database.js';
import { servicesFor } from '../src/platform/services.js';
import { SchemaError, validateArgs } from '../src/writes/schemas.js';
import { assertOwnership } from '../src/writes/ownership.js';
import { installFxStub, openDirect, resetClock, setToday, type Direct } from './direct-ops.js';

const MONTH = '2026-10'; // setToday(): 2026-10-16 noon
const D = '2026-10-16';
type Args = Record<string, unknown>;
type Refs = {
  budget: number;
  acctA: number;
  acctB: number;
  acctUsd: number;
  cat1: number;
  cat2: number;
};
let bytes: Uint8Array;
let r: Refs;

/** A copy of `o` without the key at dotted `path`. */
function drop(o: Args, path: string): Args {
  const copy = structuredClone(o);
  const keys = path.split('.');
  let cur: any = copy;
  for (const k of keys.slice(0, -1)) cur = cur[k];
  delete cur[keys.at(-1)!];
  return copy;
}

// `appOnly`: keys the app's payload carries that the headless generates itself (addTransfer's transferId).
const CASES: { op: string; args: (r: Refs) => Args; field: string; appOnly?: string[] }[] = [
  {
    op: 'transactions.add',
    args: (r) => ({
      budgetId: r.budget,
      accountId: r.acctA,
      categoryId: r.cat1,
      date: D,
      outflow: 1_000,
    }),
    field: 'date',
  },
  {
    op: 'transactions.add',
    args: (r) => ({
      budgetId: r.budget,
      accountId: r.acctA,
      categoryId: r.cat1,
      date: D,
      outflow: 1_000,
    }),
    field: 'accountId',
  },
  {
    op: 'transactions.addTransfer',
    args: (r) => ({
      budgetId: r.budget,
      source: { accountId: r.acctA, date: D, outflow: 500 },
      destination: { accountId: r.acctB, date: D, inflow: 500 },
    }),
    field: 'source.accountId',
    appOnly: ['transferId'],
  },
  {
    op: 'transactions.addTransfer',
    args: (r) => ({
      budgetId: r.budget,
      source: { accountId: r.acctA, date: D, outflow: 500 },
      destination: { accountId: r.acctB, date: D, inflow: 500 },
    }),
    field: 'destination.date',
    appOnly: ['transferId'],
  },
  {
    op: 'monthlyBudgets.batchUpsertAssignments',
    args: (r) => ({
      assignments: [{ categoryId: r.cat1, amount: 2_000, month: MONTH, budgetId: r.budget }],
    }),
    field: 'assignments.0.amount',
  },
  ...(['input.schedule', 'input.schedule.startDate'] as const).map((field) => ({
    op: 'recurring.create',
    args: (r: Refs) => ({
      input: {
        budgetId: r.budget,
        accountId: r.acctA,
        categoryId: r.cat1,
        name: 'Rent',
        amount: 80_000,
        direction: 'outflow',
        schedule: { startDate: '2026-10-20', intervalUnit: 'month', intervalCount: 1 },
      },
    }),
    field,
  })),
];

beforeAll(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
  for (const m of ['log', 'warn', 'info', 'debug', 'error'] as const)
    vi.spyOn(console, m).mockImplementation(() => {});
  installLocalStorageShim();
  resetLoaderError();
  installFxStub();
  setToday();
  const db = await createHeadlessDatabase();
  const s = servicesFor(db);
  const budget = await s.budgets.createBudget({
    name: 'B',
    space_id: 'space-fuzz',
    display_currency: 'EUR',
    badge_icon: 'x',
    number_format: 'en-US',
    create_default_categories: true,
  } as never);
  const acctA = (
    await s.accounts.createAccount('Checking', budget, 'checking', 'EUR', 1_000_000 as never)
  ).ID;
  const acctB = (await s.accounts.createAccount('Savings', budget, 'savings', 'EUR', 0 as never))
    .ID;
  const acctUsd = (await s.accounts.createAccount('Dollars', budget, 'savings', 'USD', 0 as never))
    .ID;
  const [cat1, cat2] = s.monthlyBudgets
    .getMonthlyBudget(MONTH, budget)
    .map((x) => x.CategoryID)
    .sort((a, b) => a - b);
  bytes = await (db as unknown as { backup(): Promise<Uint8Array> }).backup();
  r = { budget, acctA, acctB, acctUsd, cat1: cat1!, cat2: cat2! };
}, 60_000);

afterAll(() => {
  resetClock();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Runs `op` on a fresh database from the template; `before` creates what the op refers to (its id is passed on). */
async function onDevice(
  op: string,
  args: (id: number) => Args,
  before?: (d: Direct) => Promise<unknown>
): Promise<unknown> {
  const d = await openDirect(bytes);
  try {
    const out = before ? await before(d) : undefined;
    const id =
      typeof out === 'number'
        ? out
        : ((out as { id?: number; ID?: number } | undefined)?.id ??
          (out as { ID?: number } | undefined)?.ID ??
          0);
    const a = args(id);
    // a throw out of prepareMutationArgs is the engine's 'prepare' phase (failed op, no rebuild); after it, 'apply' (76)
    try {
      await prepareMutationArgs(op, a);
    } catch (e) {
      throw Object.assign(new Error(`prepare: ${(e as Error).message}`), { phase: 'prepare' });
    }
    try {
      return await d.local(op, a);
    } catch (e) {
      throw Object.assign(new Error(`apply: ${(e as Error).message}`), { phase: 'apply' });
    }
  } finally {
    d.close();
  }
}
const phaseOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { phase?: string; message?: string }) => e.phase ?? `other: ${e.message}`
  );
/** What the write path answers before the engine: validateArgs, then assertOwnership on the live DB. */
async function refusal(
  op: string,
  args: (id: number) => Args,
  before?: (d: Direct) => Promise<unknown>
): Promise<string | undefined> {
  const d = await openDirect(bytes);
  try {
    const out = before ? await before(d) : undefined;
    const id =
      typeof out === 'number'
        ? out
        : ((out as { id?: number; ID?: number } | undefined)?.id ??
          (out as { ID?: number } | undefined)?.ID ??
          0);
    assertOwnership(
      op,
      validateArgs(op, args(id), { budgetId: r.budget }),
      d.services as never,
      r.budget
    );
  } catch (e) {
    if (e instanceof SchemaError) return e.field;
    throw e;
  } finally {
    d.close();
  }
  return undefined;
}

describe('schema-required fields the runtime requires (real registry + core)', () => {
  it.each(CASES)(
    '$op without $field: runtime throws, schema refuses',
    async ({ op, args, field, appOnly = [] }) => {
      const app = { ...args(r), ...Object.fromEntries(appOnly.map((k) => [k, 'tr-probe'])) };
      await expect(phaseOf(onDevice(op, () => app))).resolves.toBe('ok'); // control: the payload is valid with the field
      await expect(phaseOf(onDevice(op, () => drop(app, field)))).resolves.not.toBe('ok');
      expect(await refusal(op, () => drop(args(r), field))).toBe(field);
    }
  );
});

// Two-field rules on split lines and on recurring templates (core recurring/index.ts:420-460,
// split-service.ts:476-482, registry transactions.ts:620-660). Each row: the valid payload runs, the broken one
// throws in the phase measured on the real runtime, and the schema refuses it naming `field`.
const SPLITS = (r: Refs) => [
  { categoryId: r.cat1, outflow: 600 },
  { categoryId: r.cat2, outflow: 400 },
];
const REC = (r: Refs, over: Args = {}) => ({
  input: {
    budgetId: r.budget,
    accountId: r.acctA,
    name: 'Rent',
    amount: 1_000,
    direction: 'outflow',
    schedule: { startDate: '2026-10-20', intervalUnit: 'month', intervalCount: 1 },
    splits: SPLITS(r),
    ...over,
  },
});
const line0 = (r: Refs, l: Args) => [l, SPLITS(r)[1]];
const TX = (r: Refs) => ({
  budgetId: r.budget,
  accountId: r.acctA,
  categoryId: r.cat1,
  date: D,
  outflow: 1_000,
});
const RECURRING_PLAIN = (r: Refs) => REC(r, { splits: undefined, categoryId: r.cat1 });

const CROSS: {
  name: string;
  op: string;
  ok: (r: Refs, id: number) => Args;
  bad: (r: Refs, id: number) => Args;
  before?: (r: Refs) => (d: Direct) => Promise<unknown>;
  phase: 'apply' | 'prepare';
  field: string;
}[] = [
  {
    name: 'add split line with neither categoryId nor transferAccountId',
    op: 'transactions.add',
    phase: 'prepare',
    field: 'splits.0',
    ok: (r) => ({ ...TX(r), categoryId: undefined, splits: SPLITS(r) }),
    bad: (r) => ({ ...TX(r), categoryId: undefined, splits: line0(r, { outflow: 600 }) }),
  },
  {
    name: 'saveSplits line with neither category_id nor transfer_account_id',
    op: 'transactions.saveSplits',
    phase: 'apply',
    field: 'splits.0',
    before: (r) => (d) => d.local('transactions.add', TX(r)),
    ok: (r, id) => ({
      transactionId: id,
      splits: [
        { category_id: r.cat1, outflow: 600 },
        { category_id: r.cat2, outflow: 400 },
      ],
    }),
    bad: (r, id) => ({
      transactionId: id,
      splits: [{ outflow: 600 }, { category_id: r.cat2, outflow: 400 }],
    }),
  },
  {
    name: 'recurring split line with neither category nor transfer account',
    op: 'recurring.create',
    phase: 'apply',
    field: 'input.splits.0',
    ok: (r) => REC(r),
    bad: (r) => REC(r, { splits: line0(r, { outflow: 600 }) }),
  },
  {
    name: 'recurring split line with both category and transfer account',
    op: 'recurring.create',
    phase: 'apply',
    field: 'input.splits.0',
    ok: (r) => REC(r),
    bad: (r) =>
      REC(r, {
        splits: line0(r, { categoryId: r.cat1, transferAccountId: r.acctB, outflow: 600 }),
      }),
  },
  {
    name: 'recurring split line with neither inflow nor outflow',
    op: 'recurring.create',
    phase: 'apply',
    field: 'input.splits.0',
    ok: (r) => REC(r),
    bad: (r) => REC(r, { splits: line0(r, { categoryId: r.cat1 }) }),
  },
  {
    name: 'recurring split line with both inflow and outflow',
    op: 'recurring.create',
    phase: 'apply',
    field: 'input.splits.0',
    ok: (r) => REC(r),
    bad: (r) => REC(r, { splits: line0(r, { categoryId: r.cat1, inflow: 1, outflow: 600 }) }),
  },
  // template-level rules (core recurring/index.ts:389-410 checkKeptSplits, :464-471, :584): ownership.ts, which
  // has the DB for recurring.update's existing template
  {
    name: 'recurring transfer (toAccountId) with split lines',
    op: 'recurring.create',
    phase: 'apply',
    field: 'input.splits',
    ok: (r) => REC(r),
    bad: (r) => REC(r, { toAccountId: r.acctB }),
  },
  {
    name: 'recurring split line transferring to its own account',
    op: 'recurring.create',
    phase: 'apply',
    field: 'input.splits',
    ok: (r) => REC(r),
    bad: (r) => REC(r, { splits: line0(r, { transferAccountId: r.acctA, outflow: 600 }) }),
  },
  {
    name: 'recurring split lines not summing to the amount',
    op: 'recurring.create',
    phase: 'apply',
    field: 'input.splits',
    ok: (r) => REC(r),
    bad: (r) => REC(r, { amount: 900 }),
  },
  {
    name: 'recurring transfer to its own account',
    op: 'recurring.create',
    phase: 'apply',
    field: 'input.toAccountId',
    ok: (r) => REC(r, { splits: undefined, toAccountId: r.acctB }),
    bad: (r) => REC(r, { splits: undefined, toAccountId: r.acctA }),
  },
  ...(
    [
      [
        'patch.splits',
        'update: new split line to the template account',
        (r: Refs) => line0(r, { transferAccountId: r.acctA, outflow: 600 }),
      ],
      [
        'patch.splits',
        'update: new split lines not summing to the amount',
        (r: Refs) => [{ categoryId: r.cat1, outflow: 600 }],
      ],
    ] as const
  ).map(([field, name, lines]) => ({
    name,
    op: 'recurring.update',
    phase: 'apply' as const,
    field,
    before: (r: Refs) => (d: Direct) => d.local('recurring.create', RECURRING_PLAIN(r)),
    ok: (r: Refs, id: number) => ({ id, patch: { splits: SPLITS(r) } }),
    bad: (r: Refs, id: number) => ({ id, patch: { splits: lines(r) } }),
  })),
  ...(
    [
      ['patch.amount', 'update: amount the kept split lines no longer sum to', { amount: 900 }],
      ['patch.toAccountId', 'update: split template turned into a transfer', { toAccountId: 0 }],
    ] as const
  ).map(([field, name, patch]) => ({
    name,
    op: 'recurring.update',
    phase: 'apply' as const,
    field,
    before: (r: Refs) => (d: Direct) => d.local('recurring.create', REC(r)),
    ok: (_r: Refs, id: number) => ({ id, patch: { name: 'Rent 2' } }),
    bad: (r: Refs, id: number) => ({
      id,
      patch: 'toAccountId' in patch ? { toAccountId: r.acctB } : patch,
    }),
  })),
  {
    name: 'update: transfer to the template account',
    op: 'recurring.update',
    phase: 'apply',
    field: 'patch.toAccountId',
    before: (r) => (d) => d.local('recurring.create', RECURRING_PLAIN(r)),
    ok: (r, id) => ({ id, patch: { toAccountId: r.acctB } }),
    bad: (r, id) => ({ id, patch: { toAccountId: r.acctA } }),
  },
  {
    name: 'recurring.update split line with neither category nor transfer account',
    op: 'recurring.update',
    phase: 'apply',
    field: 'patch.splits.0',
    before: (r) => (d) => d.local('recurring.create', RECURRING_PLAIN(r)),
    ok: (r, id) => ({ id, patch: { splits: SPLITS(r) } }),
    bad: (r, id) => ({ id, patch: { splits: line0(r, { outflow: 600 }) } }),
  },
];

describe('two-field rules the runtime enforces (real registry + core)', () => {
  it.each(CROSS)(
    '$name: runtime throws in $phase, schema refuses $field',
    async ({ op, ok, bad, before, phase, field }) => {
      await expect(phaseOf(onDevice(op, (id) => ok(r, id), before?.(r)))).resolves.toBe('ok');
      await expect(phaseOf(onDevice(op, (id) => bad(r, id), before?.(r)))).resolves.toBe(phase);
      expect(await refusal(op, (id) => bad(r, id), before?.(r))).toBe(field);
    }
  );
});

// Silent defaults: the op succeeds but an omitted field changes data the caller
// did not mention. Each row proves the effect on the real runtime, then that the write path refuses the omission.
const idOf = (out: unknown) =>
  typeof out === 'number'
    ? out
    : ((out as { id?: number; ID?: number } | undefined)?.id ??
      (out as { ID?: number } | undefined)?.ID ??
      0);
async function effectOf(
  before: ((d: Direct) => Promise<unknown>) | undefined,
  op: (id: number) => [string, Args],
  observe: (d: Direct, id: number, out: unknown) => unknown
): Promise<unknown> {
  const d = await openDirect(bytes);
  try {
    const id = idOf(before ? await before(d) : undefined);
    const [name, args] = op(id);
    const out = await d.local(name, args);
    return observe(d, id, out);
  } finally {
    d.close();
  }
}
const SPLIT_TX = (r: Refs) => ({ ...TX(r), categoryId: undefined, splits: SPLITS(r) });
const RULE = (r: Refs, action: Args) => ({
  input: {
    budgetId: r.budget,
    name: 'r',
    mode: 'one_time',
    conditions: [{ field: 'memo', operator: 'contains', value: 'x' }],
    actions: [action],
  },
});
const WEEKLY = (r: Refs) =>
  REC(r, {
    splits: undefined,
    categoryId: r.cat1,
    schedule: {
      startDate: '2026-10-20',
      intervalUnit: 'week',
      intervalCount: 2,
      endDate: '2027-06-30',
    },
  });

const SILENT: {
  name: string;
  field: string;
  before?: (r: Refs) => (d: Direct) => Promise<unknown>;
  op: (r: Refs, id: number) => [string, Args];
  observe: (d: Direct, id: number, out: unknown) => unknown;
  effect: unknown;
}[] = [
  {
    name: 'saveSplits without splits deletes every split line',
    field: 'splits',
    before: (r) => (d) => d.local('transactions.add', SPLIT_TX(r)),
    op: (_r, id) => ['transactions.saveSplits', { transactionId: id }],
    observe: (d, id) => d.services.splits.getSplitsWithMirrors(id).length,
    effect: 0,
  },
  {
    name: 'saveSplits amount without inflow/outflow sets the total to 0',
    field: 'amount',
    before: (r) => (d) => d.local('transactions.add', SPLIT_TX(r)),
    op: (_r, id) => [
      'transactions.saveSplits',
      { transactionId: id, amount: { currency: 'native' }, splits: [] },
    ],
    observe: (d, id) =>
      Number(
        (d.services.transactions.getTransactionByID(id) as unknown as { OutflowConverted: number })
          .OutflowConverted
      ),
    effect: 0,
  },
  {
    name: 'upsertAssignment without amount overwrites the assignment with 0',
    field: 'amount',
    before: (r) => (d) =>
      d.local('monthlyBudgets.upsertAssignment', {
        categoryId: r.cat1,
        amount: 5_000,
        month: MONTH,
        budgetId: r.budget,
      }),
    op: (r) => [
      'monthlyBudgets.upsertAssignment',
      { categoryId: r.cat1, month: MONTH, budgetId: r.budget },
    ],
    observe: (d) =>
      Number(
        d.services.monthlyBudgets
          .getMonthlyBudget(MONTH, r.budget)
          .find((x) => x.CategoryID === r.cat1)!.Assigned
      ),
    effect: 0,
  },
  {
    name: 'accounts.create without onBudget makes a checking account off-budget',
    field: 'onBudget',
    op: (r) => [
      'accounts.create',
      { name: 'Card', budgetId: r.budget, type: 'checking', currency: 'EUR' },
    ],
    observe: (d, _id, out) => Boolean(d.services.accounts.getAccount(idOf(out)).OnBudget),
    effect: false,
  },
  {
    name: 'recurring.update with a partial schedule resets the series to monthly ×1, no end date',
    field: 'patch.schedule.intervalUnit',
    before: (r) => (d) => d.local('recurring.create', WEEKLY(r)),
    op: (_r, id) => ['recurring.update', { id, patch: { schedule: { startDate: '2026-10-27' } } }],
    observe: (d, id) => {
      const { intervalUnit, intervalCount, endDate } = d.services.recurring.getRecurringTransaction(
        id,
        { includeInactive: true }
      ).schedule;
      return { intervalUnit, intervalCount, endDate: endDate ?? null };
    },
    effect: { intervalUnit: 'month', intervalCount: 1, endDate: null },
  },
  ...(
    [
      [
        'category.set without categoryId',
        { type: 'category.set', payload: {} },
        'input.actions.0.payload.categoryId',
      ],
      [
        'label.set without labelId',
        { type: 'label.set', payload: {} },
        'input.actions.0.payload.labelId',
      ],
      ['an action without payload', { type: 'memo.set' }, 'input.actions.0.payload'],
    ] as const
  ).map(([what, action, field]) => ({
    name: `rules.create accepts ${what} (it fails or clears on every run)`,
    field,
    op: (r: Refs): [string, Args] => ['rules.create', RULE(r, action)],
    observe: (d: Direct, _id: number, out: unknown) =>
      Object.keys(d.services.rules.getRule(idOf(out)).actions[0]!.payload ?? {}).length,
    effect: 0,
  })),
];

describe('silent defaults the write path refuses (real registry + core)', () => {
  it.each(SILENT)('$name ⇒ refused at $field', async ({ before, op, observe, effect, field }) => {
    expect(await effectOf(before?.(r), (id) => op(r, id), observe)).toEqual(effect);
    expect(await refusal(op(r, 0)[0], (id) => op(r, id)[1], before?.(r))).toBe(field);
  });
});

// addTransfer legs: core accepts any two legs, so a 0, missing or unequal
// same-currency destination makes money leave one account and land nowhere. ownership.ts checks the legs against
// the accounts' currencies: one direction each, opposite directions, equal amounts within one currency.
const TR = 'tr-probe';
const leg = (accountId: number, o: Args) => ({ accountId, date: D, ...o });
const transferNet = (d: Direct) =>
  Number(
    d.rows<{ n: number }>(
      'SELECT SUM(InflowConverted - OutflowConverted) AS n FROM transactions WHERE TransferID = ?',
      TR
    )[0]!.n
  );
async function transferOutcome(
  source: Args,
  destination: Args
): Promise<{ net: number; refused: string | undefined }> {
  const net = Number(
    await effectOf(
      undefined,
      () => [
        'transactions.addTransfer',
        { budgetId: r.budget, transferId: TR, source, destination },
      ],
      transferNet
    )
  );
  return {
    net,
    refused: await refusal('transactions.addTransfer', () => ({ source, destination })),
  };
}

describe('addTransfer legs (real registry + core)', () => {
  it.each([
    ['500 / 0', { outflow: 500_000 }, { inflow: 0 }, -500_000, 'destination'],
    ['500 / destination without amount', { outflow: 500_000 }, {}, -500_000, 'destination'],
    ['500 / 300 same currency', { outflow: 500_000 }, { inflow: 300_000 }, -200_000, 'destination'],
    ['0 / 0', {}, {}, 0, 'source'],
    ['both legs outflow', { outflow: 500_000 }, { outflow: 500_000 }, -1_000_000, 'destination'],
  ] as const)('%s: money lost, refused', async (_n, src, dst, net, field) => {
    expect(await transferOutcome(leg(r.acctA, src), leg(r.acctB, dst))).toEqual({
      net,
      refused: field,
    });
  });

  it.each([
    [
      '500 / 500 same currency',
      () => leg(r.acctA, { outflow: 500_000 }),
      () => leg(r.acctB, { inflow: 500_000 }),
    ],
    [
      'inverted (source receives, destination pays)',
      () => leg(r.acctA, { inflow: 500_000 }),
      () => leg(r.acctB, { outflow: 500_000 }),
    ],
    [
      'EUR -> USD 500 / 540',
      () => leg(r.acctA, { outflow: 500_000 }),
      () => leg(r.acctUsd, { inflow: 540_000 }),
    ],
    [
      'explicit zero on the other side',
      () => leg(r.acctA, { outflow: 500_000, inflow: 0 }),
      () => leg(r.acctB, { outflow: 0, inflow: 500_000 }),
    ],
  ])('%s: accepted', async (_n, src, dst) => {
    expect(
      await refusal('transactions.addTransfer', () => ({ source: src(), destination: dst() }))
    ).toBeUndefined();
  });
});
