import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '@budgero/core/browser';
import { asMilli, ZERO_MILLI } from '@budgero/core/money/index.js';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { servicesFor } from '../src/platform/services.js';
import { Verdicts } from '../src/writes/verdict.js';
import { WriteEngine, type WriteRequest } from '../src/writes/engine.js';
import { bodyHash } from '../src/writes/canonical.js';
import type { HeadlessState } from '../src/state.js';
import type { Ledger } from '../src/platform/ledger.js';
import { apiFixture, CONFIG, WRITE, type Fixture } from './api-fixture.js';

const KEY = 'key-0000000000000001';
const M = '2026-11';
let db: unknown;
let s: Services;
let budgetId: number;
let acct: number;
let acct2: number;
let leg: number; // a transfer leg
let tx: number;
let catA: number; // Nov 1000 assigned, nothing spent
let catB: number;
let catC: number; // Nov 1000, Dec 100, Dec spending 1100: a Nov decrease overspends Dec
let f: Fixture | undefined;
let executed: WriteRequest[];
const diag = {
  cursor: 0,
  catchUpInProgress: false,
  pendingCount: 0,
  connected: true,
  receiveIdle: true,
};

beforeAll(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  db = await createHeadlessDatabase();
  s = servicesFor(db as object);
  budgetId = await s.budgets.createBudget({
    name: 'B',
    display_currency: 'EUR',
    badge_icon: 'x',
    number_format: 'en-US',
    create_default_categories: true,
  });
  acct = (await s.accounts.createAccount('A', budgetId, 'checking', 'EUR', ZERO_MILLI)).ID;
  acct2 = (await s.accounts.createAccount('S', budgetId, 'savings', 'EUR', ZERO_MILLI)).ID;
  [catA, catB, catC] = s.monthlyBudgets
    .getMonthlyBudget(M, budgetId)
    .slice(0, 3)
    .map((r) => r.CategoryID) as [number, number, number]; // budget rows, not system categories
  s.monthlyBudgets.upsertMonthlyAssignment(catA, asMilli(1000), M, budgetId);
  s.monthlyBudgets.upsertMonthlyAssignment(catC, asMilli(1000), M, budgetId);
  s.monthlyBudgets.upsertMonthlyAssignment(catC, asMilli(100), '2026-12', budgetId);
  await s.transactions.addTransaction(
    ZERO_MILLI,
    asMilli(1100),
    acct,
    catC,
    budgetId,
    '2026-12-05',
    '',
    '',
    'Shop'
  );
  tx = await s.transactions.addTransaction(
    ZERO_MILLI,
    asMilli(10),
    acct,
    catB,
    budgetId,
    '2026-11-05',
    '',
    '',
    'Shop'
  );
  leg = await s.transactions.addTransaction(
    ZERO_MILLI,
    asMilli(5),
    acct,
    catB,
    budgetId,
    '2026-11-06',
    '',
    'tid-1',
    'Shop'
  );
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  executed = [];
});
afterEach(async () => {
  await f?.close();
  f = undefined;
  vi.restoreAllMocks();
});
afterAll(() => {
  db = undefined;
});

/** A real engine whose pipeline fails in prepare; `executed` records every request handed to it. */
async function setup(
  state: HeadlessState = 'live',
  seed?: (ledger: Ledger) => Promise<void>,
  withDb = true
): Promise<Fixture> {
  const fx = await apiFixture({
    state,
    db: withDb ? db : undefined,
    over: { config: { ...CONFIG, budgetId, readOnly: false } },
    seed: seed ? ({ ledger }) => seed(ledger) : undefined,
  });
  const ledger = fx.ctx.ledger!;
  const engine = new WriteEngine({
    sm: fx.ctx.sm,
    ledger,
    verdicts: new Verdicts({ ledger, sm: fx.ctx.sm, onReordered: () => {} }),
    applyPhaseLock: fx.ctx.applyPhaseLock,
    dir: fx.ctx.dir,
    quarantine: { blocking: () => false },
    diagnostics: () => diag,
    blobCheckPassed: () => true,
    run: async () => {
      throw new Error('prepare failed');
    },
    exit: () => {},
    halt: async () => {},
  });
  const real = engine.execute.bind(engine);
  engine.execute = (req) => {
    executed.push(structuredClone(req));
    return real(req);
  };
  fx.ctx.writes = engine;
  f = fx;
  return fx;
}
const send = (fx: Fixture, method: string, path: string, body?: unknown, key = KEY) =>
  fx.req(method, path, WRITE, undefined, {
    headers: { 'idempotency-key': key },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ops = (i = 0) => executed[i]!.ops.map((o) => ({ op: o.op, args: o.args }));
async function schema(r: Response, field: string) {
  expect(r.status).toBe(422);
  expect(await r.json()).toMatchObject({ error: 'schema', field });
}
const rta = () => s.monthlyBudgets.getReadyToAssign(budgetId, M);
const assigned = (cat: number) =>
  s.monthlyBudgets.getMonthlyBudget(M, budgetId).find((r) => r.CategoryID === cat)!.Assigned;

describe('transaction wrappers', () => {
  it('POST /v1/transactions ⇒ one transactions.add with the flat fields', async () => {
    const fx = await setup();
    const body = {
      accountId: acct,
      categoryId: catB,
      date: '2026-11-24',
      outflow: 12500,
      payee: 'Esselunga',
      memo: 'spesa',
    };
    await send(fx, 'POST', '/v1/transactions', body);
    expect(ops()).toEqual([{ op: 'transactions.add', args: { ...body, budgetId } }]);
    expect(executed[0]!.ops[0]!.create).toBe(true);
  });

  it('PATCH with memo+cleared ⇒ [updateColumn memo, setCleared] in that order', async () => {
    const fx = await setup();
    await send(fx, 'PATCH', `/v1/transactions/${tx}`, { cleared: true, memo: 'x' });
    expect(ops()).toEqual([
      { op: 'transactions.updateColumn', args: { id: tx, columnName: 'Memo', newValue: 'x' } },
      { op: 'transactions.setCleared', args: { ids: [tx], cleared: true } },
    ]);
  });

  it('PATCH maps every field to its column, in the fixed order', async () => {
    const fx = await setup();
    await send(fx, 'PATCH', `/v1/transactions/${tx}`, {
      inflow: 10,
      outflow: 20,
      categoryId: catA,
      date: '2026-11-02',
      payee: 'P',
      memo: 'm',
      accountId: acct2,
    });
    expect(ops().map((o) => o.args.columnName)).toEqual([
      'Memo',
      'Payee',
      'Date',
      'CategoryID',
      'AccountID',
      'OutflowNative',
      'InflowNative',
    ]);
  });

  it('PATCH accountId ⇒ updateColumn AccountID; missing account or transfer leg ⇒ 422 accountId', async () => {
    const fx = await setup();
    await send(fx, 'PATCH', `/v1/transactions/${tx}`, { accountId: acct2 });
    expect(ops()).toEqual([
      {
        op: 'transactions.updateColumn',
        args: { id: tx, columnName: 'AccountID', newValue: acct2 },
      },
    ]);
    await schema(
      await send(
        fx,
        'PATCH',
        `/v1/transactions/${tx}`,
        { accountId: 999999 },
        'key-0000000000000002'
      ),
      'accountId'
    );
    await schema(
      await send(
        fx,
        'PATCH',
        `/v1/transactions/${leg}`,
        { accountId: acct2 },
        'key-0000000000000003'
      ),
      'accountId'
    );
    await schema(
      await send(fx, 'PATCH', `/v1/transactions/${tx}`, { accountId: 0 }, 'key-0000000000000004'),
      'accountId'
    );
    expect(executed).toHaveLength(1);
  });

  it('PATCH {} and PATCH {foo:1} ⇒ 422 schema, no record, lock released', async () => {
    const fx = await setup();
    await schema(await send(fx, 'PATCH', `/v1/transactions/${tx}`, {}), 'body');
    await schema(await send(fx, 'PATCH', `/v1/transactions/${tx}`, { foo: 1 }), 'foo');
    await schema(await send(fx, 'PATCH', `/v1/transactions/${tx}`, { outflow: -1 }), 'outflow');
    expect(fx.ctx.ledger!.byKey(KEY)).toBeUndefined();
    expect(executed).toHaveLength(0);
    await send(fx, 'PATCH', `/v1/transactions/${tx}`, { memo: 'ok' }); // the write lock is free: the request reaches the pipeline
    expect(executed).toHaveLength(1);
    expect(fx.ctx.ledger!.byKey(KEY)).toBeDefined();
  });

  it('PATCH / DELETE a foreign or non-numeric id ⇒ 422 id', async () => {
    const fx = await setup();
    await schema(await send(fx, 'PATCH', '/v1/transactions/999999', { memo: 'x' }), 'id');
    await schema(await send(fx, 'DELETE', '/v1/transactions/abc'), 'id');
    expect(executed).toHaveLength(0);
  });

  it('DELETE ⇒ one transactions.delete, no body needed', async () => {
    const fx = await setup();
    await send(fx, 'DELETE', `/v1/transactions/${tx}`);
    expect(ops()).toEqual([{ op: 'transactions.delete', args: { id: tx } }]);
  });

  it('POST /v1/transfers stores generated.transferId and passes it in args', async () => {
    const fx = await setup();
    const leg = (inflow: number, outflow: number) => ({
      accountId: acct,
      date: '2026-11-26',
      inflow,
      outflow,
    });
    await send(fx, 'POST', '/v1/transfers', { source: leg(0, 50), destination: leg(50, 0) }); // equal accounts pass the schema
    const id = ops()[0]!.args.transferId as string;
    expect(ops()[0]!.op).toBe('transactions.addTransfer');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(fx.ctx.ledger!.byKey(KEY)!.generated.transferId).toBe(id);
  });
});

const STATES: HeadlessState[] = [
  'bootstrapping',
  'restoring',
  'live',
  'outbox_blocked',
  'halted',
  'shutting_down',
];
it.each(STATES)(
  'POST /v1/transactions in %s: an answerable key answers from its record; a new key 503 outside live',
  async (state) => {
    const ADD = { accountId: acct, date: '2026-11-26', outflow: 100 };
    const fx = await setup(state, (ledger) =>
      ledger.upsert({
        key: KEY,
        bodyHash: bodyHash('POST', '/v1/transactions', ADD),
        nonce: 'n',
        base: 0,
        reordered: false,
        partial: false,
        generated: {},
        ops: [{ opId: 'hdl_a', state: 'acked', version: 3, create: true }],
      } as never)
    );
    expect((await send(fx, 'POST', '/v1/transactions', ADD)).status).toBe(200);
    const fresh = await send(fx, 'POST', '/v1/transactions', ADD, 'key-0000000000000002');
    if (state === 'live')
      expect(fresh.status).not.toBe(503); // the gate is open: the fake pipeline fails it
    else expect(fresh.status).toBe(503);
  }
);

describe('PUT /v1/months/{m}/categories/{id}/assigned', () => {
  const put = (fx: Fixture, cat: number, body: unknown, m = M) =>
    send(fx, 'PUT', `/v1/months/${m}/categories/${cat}/assigned`, body);

  it('assigned over RTA ⇒ 422 unless allowOverAssign', async () => {
    const fx = await setup();
    const amount = assigned(catB) + Math.max(rta(), 0) + 10;
    await schema(await put(fx, catB, { amount }), 'allowOverAssign');
    expect(executed).toHaveLength(0);
    await put(fx, catB, { amount, allowOverAssign: true });
    expect(ops()).toEqual([
      {
        op: 'monthlyBudgets.upsertAssignment',
        args: { categoryId: catB, amount, month: M, budgetId },
      },
    ]);
  });

  it('the generic op applies the same over-assign check', async () => {
    const fx = await setup();
    const r = await send(fx, 'POST', '/v1/ops/monthlyBudgets.upsertAssignment', {
      categoryId: catB,
      amount: assigned(catB) + Math.max(rta(), 0) + 10,
      month: M,
    });
    await schema(r, 'allowOverAssign');
    expect(executed).toHaveLength(0);
  });

  it('assigned decrease causing future overspend ⇒ 422 unless allowOverspend', async () => {
    const fx = await setup();
    await schema(await put(fx, catC, { amount: 500 }), 'allowOverspend');
    expect(executed).toHaveLength(0);
    await put(fx, catC, { amount: 500, allowOverspend: true });
    expect(ops()[0]!.args.amount).toBe(500);
  });

  it('a decrease that overspends nothing passes; bad month, missing amount, foreign category ⇒ 422', async () => {
    const fx = await setup();
    await put(fx, catA, { amount: 900 });
    expect(executed).toHaveLength(1);
    await schema(await put(fx, catA, { amount: 900 }, '2026-13'), 'month');
    await schema(await put(fx, catA, {}), 'amount');
    // a fresh key: the first one is recorded, and a different body under it answers key_reuse before live checks
    await schema(
      await send(
        fx,
        'PUT',
        `/v1/months/${M}/categories/999999/assigned`,
        { amount: 0 },
        'key-0000000000000003'
      ),
      'categoryId'
    );
  });
});

describe('POST /v1/months/{m}/move', () => {
  const move = (fx: Fixture, body: unknown, m = M) =>
    send(fx, 'POST', `/v1/months/${m}/move`, body);

  it('move cat→cat above Available ⇒ 422 amount, nothing executed (no silent cap)', async () => {
    const fx = await setup();
    await schema(await move(fx, { from: catA, to: catB, amount: 5000 }), 'amount'); // catA has 1000
    await schema(await move(fx, { from: catA, to: catB, amount: 1001 }), 'amount');
    expect(executed).toHaveLength(0);
  });

  it('move cat→cat of exactly Available issues two absolute totals', async () => {
    const fx = await setup();
    const b = assigned(catB);
    await move(fx, { from: catA, to: catB, amount: 1000 });
    expect(ops()).toEqual([
      {
        op: 'monthlyBudgets.batchUpsertAssignments',
        args: {
          assignments: [
            { categoryId: catA, amount: 0, month: M, budgetId },
            { categoryId: catB, amount: b + 1000, month: M, budgetId },
          ],
        },
      },
    ]);
  });

  it('move cat→rta ⇒ one entry; a source with nothing available ⇒ 422', async () => {
    const fx = await setup();
    await move(fx, { from: catA, to: 'rta', amount: 300 });
    expect(ops()[0]!.args.assignments).toEqual([
      { categoryId: catA, amount: 700, month: M, budgetId },
    ]);
    await schema(
      await send(
        fx,
        'POST',
        `/v1/months/${M}/move`,
        { from: catB, to: 'rta', amount: 1 },
        'key-0000000000000003'
      ),
      'amount'
    ); // catB spent 10, nothing assigned
  });

  it('move overspending the source in a future month ⇒ 422 unless allowOverspend', async () => {
    const fx = await setup();
    await schema(await move(fx, { from: catC, to: catA, amount: 500 }), 'allowOverspend');
    await move(fx, { from: catC, to: catA, amount: 500, allowOverspend: true });
    expect(executed).toHaveLength(1);
  });

  it('move from rta ⇒ one entry, over-assign checked', async () => {
    const fx = await setup();
    const amount = Math.max(rta(), 0) + 10;
    await schema(await move(fx, { from: 'rta', to: catB, amount }), 'allowOverAssign');
    expect(executed).toHaveLength(0);
    await move(fx, { from: 'rta', to: catB, amount, allowOverAssign: true });
    expect(ops()[0]!.args.assignments).toEqual([
      { categoryId: catB, amount: assigned(catB) + amount, month: M, budgetId },
    ]);
  });

  it('move from == to, amount 0, month 2026-13, foreign category ⇒ 422', async () => {
    const fx = await setup();
    await schema(await move(fx, { from: catA, to: catA, amount: 10 }), 'to');
    await schema(await move(fx, { from: 'rta', to: 'rta', amount: 10 }), 'to');
    await schema(await move(fx, { from: catA, to: catB, amount: 0 }), 'amount');
    await schema(await move(fx, { from: catA, to: catB, amount: 10 }, '2026-13'), 'month');
    await schema(await move(fx, { from: catA, to: 999_999, amount: 10 }), 'to');
    expect(executed).toHaveLength(0);
  });

  it('no DB and not live: a new request still ⇒ 503 not_ready before the engine', async () => {
    const fx = await setup('restoring', undefined, false);
    const r = await move(fx, { from: catA, to: catB, amount: 1 });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'not_ready' });
    expect(executed).toHaveLength(0);
    expect(fx.ctx.ledger!.byKey(KEY)).toBeUndefined();
  });

  it('no DB: a new request ⇒ 503 not_ready; a retry the record answers ⇒ its answer', async () => {
    const BODY = { from: catA, to: catB, amount: 1 };
    const path = `/v1/months/${M}/move`;
    let fx = await setup('live', undefined, false);
    const r = await move(fx, BODY);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'not_ready' });
    await fx.close();
    fx = await setup(
      'outbox_blocked',
      (ledger) =>
        ledger.upsert({
          key: KEY,
          bodyHash: bodyHash('POST', path, BODY),
          nonce: 'n',
          base: 0,
          reordered: false,
          partial: false,
          generated: {},
          ops: [{ opId: 'hdl_a', state: 'acked', version: 3 }],
        } as never),
      false
    );
    expect((await move(fx, BODY)).status).toBe(200);
  });
});
