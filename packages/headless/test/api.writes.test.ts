import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZERO_MILLI } from '@budgero/core/money/index.js';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { servicesFor } from '../src/platform/services.js';
import { CREATE_OPS } from '../src/api/routes-write.js';
import { Verdicts } from '../src/writes/verdict.js';
import { WriteEngine } from '../src/writes/engine.js';
import { bodyHash } from '../src/writes/canonical.js';
import type { HeadlessState } from '../src/state.js';
import type { Ledger } from '../src/platform/ledger.js';
import { apiFixture, CONFIG, READ, WRITE, type Fixture } from './api-fixture.js';

const KEY = 'key-0000000000000001';
let db: unknown;
let budgetId: number;
let acct1: number;
let acct2: number;
let f: Fixture | undefined;
let succeed = false;
let specs: { op: string; payload: any; idempotencyKey?: string }[];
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
  const s = servicesFor(db as object);
  budgetId = await s.budgets.createBudget({
    name: 'B',
    display_currency: 'EUR',
    badge_icon: 'x',
    number_format: 'en-US',
    create_default_categories: true,
  });
  acct1 = (await s.accounts.createAccount('A', budgetId, 'checking', 'EUR', ZERO_MILLI)).ID;
  acct2 = (await s.accounts.createAccount('B', budgetId, 'savings', 'EUR', ZERO_MILLI)).ID;
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  specs = [];
  succeed = false;
});
afterEach(async () => {
  await f?.close();
  f = undefined;
  vi.restoreAllMocks();
});
afterAll(() => {
  db = undefined;
});

/** A real engine over the fixture's ledger; the pipeline is a fake that records each spec and then fails in prepare (or succeeds). */
async function setup(
  state: HeadlessState,
  allowDestructive = false,
  seed?: (ledger: Ledger) => Promise<void>
): Promise<Fixture> {
  const fx = await apiFixture({
    state,
    db,
    over: { config: { ...CONFIG, budgetId, readOnly: false, allowDestructive } },
    seed: seed ? ({ ledger }) => seed(ledger) : undefined,
  });
  const ledger = fx.ctx.ledger!;
  const verdicts = new Verdicts({ ledger, sm: fx.ctx.sm, onReordered: () => {} });
  fx.ctx.writes = new WriteEngine({
    sm: fx.ctx.sm,
    ledger,
    verdicts,
    applyPhaseLock: fx.ctx.applyPhaseLock,
    dir: fx.ctx.dir,
    quarantine: { blocking: () => false },
    diagnostics: () => diag,
    blobCheckPassed: () => true,
    run: async (spec) => {
      specs.push(spec as never);
      if (succeed) return { result: null };
      throw new Error('prepare failed');
    },
    exit: () => {},
    halt: async () => {},
  });
  f = fx;
  return fx;
}
const post = (fx: Fixture, op: string, body: unknown, key: string | null = KEY, token = WRITE) =>
  fx.req('POST', `/v1/ops/${op}`, token, undefined, {
    headers: key ? { 'idempotency-key': key } : {},
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const PAYEE = { name: 'Shop' };
const TRANSFER = () => ({
  source: { accountId: acct1, date: '2026-11-26', outflow: 50 },
  destination: { accountId: acct2, date: '2026-11-26', inflow: 50 },
});

describe('POST /v1/ops/{op}', () => {
  it('closed op ⇒ 403 policy', async () => {
    const fx = await setup('live');
    const r = await post(fx, 'history.undo', {});
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'policy' });
    expect(fx.ctx.ledger!.byKey(KEY)).toBeUndefined();
  });

  it('destructive: refused without allowDestructive, executes with it', async () => {
    let fx = await setup('live');
    expect((await post(fx, 'payees.removeUnused', { ids: [1] })).status).toBe(403);
    expect(specs).toHaveLength(0);
    await fx.close();
    fx = await setup('live', true);
    await post(fx, 'payees.removeUnused', { ids: [1] });
    expect(specs.map((s) => s.op)).toEqual(['payees.removeUnused']);
  });

  it('missing / short / dotted / push-drain (pushq_) Idempotency-Key ⇒ 422 schema', async () => {
    const fx = await setup('live');
    for (const k of [null, 'a'.repeat(15), `${'a'.repeat(15)}.`, `pushq_${'a'.repeat(16)}`]) {
      const r = await post(fx, 'payees.add', PAYEE, k);
      expect(r.status).toBe(422);
      expect(await r.json()).toMatchObject({ error: 'schema', field: 'Idempotency-Key' });
    }
  });

  it.each([
    ['invalid JSON', '{nope'],
    ['array', '[]'],
    ['70 KiB', JSON.stringify({ name: 'x'.repeat(70 * 1024) })],
  ])('%s body ⇒ 422 schema body, ledger untouched, a valid retry proceeds', async (_n, body) => {
    const fx = await setup('live');
    const r = await post(fx, 'payees.add', body);
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ error: 'schema', field: 'body' });
    expect(fx.ctx.ledger!.byKey(KEY)).toBeUndefined();
    await post(fx, 'payees.add', PAYEE);
    expect(specs).toHaveLength(1);
  });

  it('unknown args ⇒ 422 schema with field; foreign id ⇒ 422 (ownership), no ledger record', async () => {
    const fx = await setup('live');
    let r = await post(fx, 'payees.add', { name: 'x', bogus: 1 });
    expect(r.status).toBe(422);
    expect((await r.json()).field).toBe('bogus');
    r = await post(fx, 'accounts.update', { id: 999_999, name: 'x' });
    expect(r.status).toBe(422);
    expect(fx.ctx.ledger!.byKey(KEY)).toBeUndefined();
  });

  it('transactions.add without date ⇒ 422 schema date before the engine runs, no ledger record', async () => {
    const fx = await setup('live');
    const r = await post(fx, 'transactions.add', { accountId: acct1, outflow: 5, payee: 'Shop' });
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ error: 'schema', field: 'date' });
    expect(specs).toHaveLength(0);
    expect(fx.ctx.ledger!.byKey(KEY)).toBeUndefined();
  });

  it('readOnly: every write route ⇒ 403 read_only after auth; engine, ledger and outbox untouched', async () => {
    const fx = await setup('live');
    fx.ctx.config = { ...fx.ctx.config!, readOnly: true };
    const writes: [string, string, unknown][] = [
      ['POST', '/v1/ops/payees.add', PAYEE],
      ['POST', '/v1/transactions', { accountId: acct1, date: '2026-11-26', outflow: 5 }],
      ['PATCH', '/v1/transactions/1', { memo: 'x' }],
      ['DELETE', '/v1/transactions/1', undefined],
      ['POST', '/v1/transfers', TRANSFER()],
      ['PUT', '/v1/months/2026-11/categories/1/assigned', { amount: 5 }],
      ['POST', '/v1/months/2026-11/move', { from: 'rta', to: 1, amount: 5 }],
    ];
    for (const [method, path, body] of writes) {
      const r = await fx.req(method, path, WRITE, undefined, {
        headers: { 'idempotency-key': KEY },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect([method, path, r.status, await r.json()]).toEqual([
        method,
        path,
        403,
        { error: 'read_only' },
      ]);
    }
    expect(specs).toHaveLength(0);
    expect(fx.ctx.ledger!.byKey(KEY)).toBeUndefined();
    expect(fx.ctx.outbox!.currentIds().size).toBe(0);
    // no route stays 404, read-only or not
    expect((await fx.req('POST', '/v1/not-a-route', WRITE, undefined, { body: '{}' })).status).toBe(
      404
    );
    // auth still comes first, reads stay open
    expect(
      (await fx.req('POST', '/v1/transactions', 'nope', undefined, { body: '{}' })).status
    ).toBe(401);
    expect((await fx.req('POST', '/v1/transactions', READ, undefined, { body: '{}' })).status).toBe(
      403
    );
    expect((await fx.req('GET', '/v1/status', READ)).status).toBe(200);
  });

  it('read token on a write route ⇒ 403 role, nothing recorded', async () => {
    const fx = await setup('live');
    const r = await post(fx, 'payees.add', PAYEE, KEY, READ);
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'role' });
    expect(specs).toHaveLength(0);
    expect(fx.ctx.ledger!.byKey(KEY)).toBeUndefined();
  });

  it('write token on a write route ⇒ 202 pending with the mutation id', async () => {
    const fx = await setup('live');
    succeed = true;
    const pending = post(fx, 'payees.add', PAYEE);
    await vi.waitFor(() => expect(specs).toHaveLength(1));
    await fx.ctx.writes!.answerInFlight(); // no server here: nothing dequeues, answer now instead of after 30 s
    const r = await pending;
    expect(r.status).toBe(202);
    const body = await r.json();
    const id = fx.ctx.ledger!.byKey(KEY)!.ops[0]!.opId;
    expect(body).toMatchObject({ status: 'pending', mutationIds: [id] });
    expect(specs[0]).toMatchObject({ op: 'payees.add', idempotencyKey: id });
  });

  it('not_configured ⇒ 503', async () => {
    f = await apiFixture({ state: 'not_configured' });
    expect((await f.req('POST', '/v1/ops/payees.add', WRITE)).status).toBe(503);
  });

  it('restoring + new key ⇒ 503', async () => {
    const fx = await setup('restoring');
    expect((await post(fx, 'payees.add', PAYEE)).status).toBe(503);
    expect(specs).toHaveLength(0);
  });

  it('outbox_blocked + retry of an acked key ⇒ 200 from the record', async () => {
    const fx = await setup('outbox_blocked', false, (ledger) =>
      ledger.upsert({
        key: KEY,
        bodyHash: bodyHash('POST', '/v1/ops/payees.add', PAYEE),
        nonce: 'n',
        base: 0,
        reordered: false,
        partial: false,
        generated: {},
        ops: [{ opId: 'hdl_a', state: 'acked', version: 3 }],
      } as never)
    );
    const r = await post(fx, 'payees.add', PAYEE);
    expect(r.status).toBe(200);
    expect(specs).toHaveLength(0);
  });

  it('same key, different body ⇒ 422 key_reuse', async () => {
    const fx = await setup('outbox_blocked', false, (ledger) =>
      ledger.upsert({
        key: KEY,
        bodyHash: bodyHash('POST', '/v1/ops/payees.add', PAYEE),
        nonce: 'n',
        base: 0,
        reordered: false,
        partial: false,
        generated: {},
        ops: [{ opId: 'hdl_a', state: 'acked', version: 3 }],
      } as never)
    );
    const r = await post(fx, 'payees.add', { name: 'Other' });
    expect(r.status).toBe(422);
    expect(await r.json()).toEqual({ error: 'key_reuse' });
  });

  it('addTransfer: route generates transferId into the args and the record; a retry keeps it', async () => {
    const fx = await setup('live');
    await post(fx, 'transactions.addTransfer', TRANSFER());
    const first = specs[0]!.payload.transferId as string;
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(fx.ctx.ledger!.byKey(KEY)!.generated.transferId).toBe(first);
    expect(specs[0]!.payload.source.accountId).toBe(acct1);
    expect(
      (await post(fx, 'transactions.addTransfer', { ...TRANSFER(), transferId: 'x' })).status
    ).toBe(422); // never the caller's
  });

  it('addTransfer retry of an unexecuted (intent) record re-executes with the recorded transferId', async () => {
    const fx = await setup('live', false, (ledger) =>
      ledger.upsert({
        key: KEY,
        bodyHash: bodyHash('POST', '/v1/ops/transactions.addTransfer', TRANSFER()),
        nonce: 'n',
        base: 0,
        reordered: false,
        partial: false,
        generated: { transferId: 'recorded-id' },
        ops: [{ opId: 'hdl_t', state: 'intent', create: true }],
      } as never)
    );
    await post(fx, 'transactions.addTransfer', TRANSFER());
    expect(specs).toHaveLength(1);
    expect(specs[0]!.payload.transferId).toBe('recorded-id');
  });

  const rec =
    (body: unknown, op: string, state: 'acked' | 'queued' | 'intent', extra: object = {}) =>
    (ledger: Ledger) =>
      ledger.upsert({
        key: KEY,
        bodyHash: bodyHash('POST', `/v1/ops/${op}`, body),
        nonce: 'n',
        base: 0,
        reordered: false,
        partial: false,
        generated: {},
        ops: [{ opId: 'hdl_a', state, ...(state === 'acked' ? { version: 3 } : {}), ...extra }],
      } as never);
  const GONE = { id: 999_999 }; // a hard-deleted row: ownership would refuse it

  it('applied delete (acked), same-key retry ⇒ 200 from the record, not 422', async () => {
    const fx = await setup('live', false, rec(GONE, 'transactions.delete', 'acked'));
    expect((await post(fx, 'transactions.delete', GONE)).status).toBe(200);
    expect(specs).toHaveLength(0);
  });

  it('applied delete (queued), same-key retry ⇒ 202 from the record, not 422', async () => {
    const fx = await setup('outbox_blocked', false, rec(GONE, 'transactions.delete', 'queued'));
    expect((await post(fx, 'transactions.delete', GONE)).status).toBe(202);
  });

  it('outbox_blocked retry with no services ⇒ the record answer, not 503', async () => {
    f = await apiFixture({
      state: 'outbox_blocked',
      over: { config: { ...CONFIG, readOnly: false } },
      seed: ({ ledger }) => rec(GONE, 'transactions.delete', 'acked')(ledger),
    });
    f.ctx.writes = new WriteEngine({
      sm: f.ctx.sm,
      ledger: f.ctx.ledger!,
      verdicts: new Verdicts({ ledger: f.ctx.ledger!, sm: f.ctx.sm, onReordered: () => {} }),
      applyPhaseLock: f.ctx.applyPhaseLock,
      dir: f.ctx.dir,
      quarantine: { blocking: () => false },
      diagnostics: () => diag,
      blobCheckPassed: () => true,
      run: async () => ({ result: null }),
      exit: () => {},
      halt: async () => {},
    });
    expect((await post(f, 'transactions.delete', GONE)).status).toBe(200);
  });

  /** No coordinator, so no services: the route cannot run ownership or live checks. */
  async function noServices(
    state: HeadlessState,
    seed: (ledger: Ledger) => Promise<void>
  ): Promise<Fixture> {
    f = await apiFixture({
      state,
      over: { config: { ...CONFIG, readOnly: false } },
      seed: ({ ledger }) => seed(ledger),
    });
    f.ctx.writes = new WriteEngine({
      sm: f.ctx.sm,
      ledger: f.ctx.ledger!,
      verdicts: new Verdicts({ ledger: f.ctx.ledger!, sm: f.ctx.sm, onReordered: () => {} }),
      applyPhaseLock: f.ctx.applyPhaseLock,
      dir: f.ctx.dir,
      quarantine: { blocking: () => false },
      diagnostics: () => diag,
      blobCheckPassed: () => true,
      run: async (spec) => {
        specs.push(spec as never);
        return { result: null };
      },
      exit: () => {},
      halt: async () => {},
    });
    return f;
  }

  it('no services: same key with a different body ⇒ 422 key_reuse, not 503', async () => {
    const fx = await noServices('live', rec(GONE, 'transactions.delete', 'acked'));
    const r = await post(fx, 'transactions.delete', { id: 1 });
    expect(r.status).toBe(422);
    expect(await r.json()).toEqual({ error: 'key_reuse' });
  });

  it('outbox_blocked with no services: an intent record goes to the engine ⇒ 202 blocked, nothing executes', async () => {
    const fx = await noServices('outbox_blocked', rec(GONE, 'transactions.delete', 'intent'));
    const r = await post(fx, 'transactions.delete', GONE);
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ status: 'blocked' });
    expect(specs).toHaveLength(0);
  });

  it('outbox_blocked with no services: a new key goes to the engine ⇒ 503 not_ready, nothing executes', async () => {
    const fx = await noServices('outbox_blocked', async () => {});
    const r = await post(fx, 'transactions.delete', GONE);
    expect(r.status).toBe(503);
    expect(specs).toHaveLength(0);
    expect(fx.ctx.ledger!.byKey(KEY)).toBeUndefined();
  });

  it('a reexecute (intent record) still runs ownership', async () => {
    const fx = await setup('live', false, rec(GONE, 'transactions.delete', 'intent'));
    expect((await post(fx, 'transactions.delete', GONE)).status).toBe(422);
    expect(specs).toHaveLength(0);
  });

  it('create ops match the create list', () => {
    expect([...CREATE_OPS].sort()).toEqual([
      'accounts.create',
      'categories.create',
      'categoryGroups.create',
      'recurring.create',
      'transactions.add',
      'transactions.addTransfer',
    ]);
  });

  const STATES: HeadlessState[] = [
    'not_configured',
    'bootstrapping',
    'restoring',
    'live',
    'outbox_blocked',
    'halted',
    'shutting_down',
  ];
  it.each(STATES)(
    'transactions.add in %s: new key 503 outside live; an answerable key answers from its record',
    async (state) => {
      const ADD = {
        accountId: acct1,
        categoryId: null,
        date: '2026-11-26',
        outflow: 100,
        memo: 'm',
        payee: 'Shop',
      };
      if (state === 'not_configured') {
        f = await apiFixture({ state });
        expect((await post(f, 'transactions.add', ADD)).status).toBe(503);
        return;
      }
      const fx = await setup(state, false, rec(ADD, 'transactions.add', 'acked', { create: true }));
      expect((await post(fx, 'transactions.add', ADD)).status).toBe(200);
      const fresh = await post(fx, 'transactions.add', ADD, 'key-0000000000000002');
      if (state === 'live')
        expect(fresh.status).not.toBe(503); // the gate is open: the fake pipeline fails it
      else expect(fresh.status).toBe(503);
    }
  );
});
