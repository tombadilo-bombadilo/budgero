// One connection covers every budget of its space: GET /v1/budgets and the optional `?budgetId=` on
// budget-scoped reads and writes.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZERO_MILLI } from '@budgero/core/money/index.js';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { servicesFor } from '../src/platform/services.js';
import { Verdicts } from '../src/writes/verdict.js';
import { WriteEngine } from '../src/writes/engine.js';
import { apiFixture, CONFIG, READ, WRITE, type Fixture } from './api-fixture.js';

let db: unknown;
let home: number; // the default budget (config.budgetId)
let trip: number; // a second budget of the same space
let foreign: number; // a budget of another space
let homeAcct: number;
let tripAcct: number;
let tripCat: number;
let f: Fixture | undefined;
let specs: { op: string; payload: any }[];

beforeAll(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  db = await createHeadlessDatabase();
  const s = servicesFor(db as object);
  const budget = (name: string, space: string, currency = 'EUR') =>
    s.budgets.createBudget({
      name,
      space_id: space,
      display_currency: currency,
      badge_icon: 'x',
      number_format: 'en-US',
      create_default_categories: true,
    });
  home = await budget('Home', CONFIG.spaceId);
  trip = await budget('Trip', CONFIG.spaceId, 'USD');
  foreign = await budget('Elsewhere', 'other-space');
  homeAcct = (await s.accounts.createAccount('Checking', home, 'checking', 'EUR', ZERO_MILLI)).ID;
  tripAcct = (await s.accounts.createAccount('Travel card', trip, 'checking', 'USD', ZERO_MILLI))
    .ID;
  tripCat = s.categories.getAllCategories(trip).find((c) => c.Name === 'Groceries')!.ID;
  vi.restoreAllMocks();
});
afterAll(() => {
  db = undefined;
});
beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  specs = [];
});
afterEach(async () => {
  await f?.close();
  f = undefined;
  vi.restoreAllMocks();
});

/** A live API with a real engine; the pipeline records each spec and succeeds. */
async function setup(): Promise<Fixture> {
  const fx = await apiFixture({
    state: 'live',
    db,
    over: { config: { ...CONFIG, budgetId: home, readOnly: false } },
  });
  const ledger = fx.ctx.ledger!;
  fx.ctx.writes = new WriteEngine({
    sm: fx.ctx.sm,
    ledger,
    verdicts: new Verdicts({ ledger, sm: fx.ctx.sm, onReordered: () => {} }),
    applyPhaseLock: fx.ctx.applyPhaseLock,
    dir: fx.ctx.dir,
    quarantine: { blocking: () => false },
    diagnostics: () => ({
      cursor: 0,
      catchUpInProgress: false,
      pendingCount: 0,
      connected: true,
      receiveIdle: true,
    }),
    blobCheckPassed: () => true,
    run: async (spec) => {
      specs.push(spec as never);
      return { result: null };
    },
    exit: () => {},
    halt: async () => {},
  });
  f = fx;
  return fx;
}

const get = async (path: string) => {
  const res = await f!.req('GET', path, READ);
  return { status: res.status, body: await res.json() };
};
/** No server here, so nothing dequeues: an executed write is answered (202 pending) instead of after 30 s. */
const write = async (method: string, path: string, body: unknown, key: string) => {
  let done = false;
  const pending = f!
    .req(method, path, WRITE, undefined, {
      headers: { 'idempotency-key': key },
      body: JSON.stringify(body),
    })
    .finally(() => (done = true));
  while (!done) {
    await new Promise((r) => setTimeout(r, 20));
    await f!.ctx.writes!.answerInFlight();
  }
  const res = await pending;
  return { status: res.status, body: await res.json() };
};

describe('budgets of the space', () => {
  it('GET /v1/budgets lists every budget of the space, the default marked', async () => {
    await setup();
    const { status, body } = await get('/v1/budgets');
    expect(status).toBe(200);
    expect(body.data).toEqual([
      { id: home, name: 'Home', currency: 'EUR', isDefault: true },
      { id: trip, name: 'Trip', currency: 'USD', isDefault: false },
    ]);
  });

  it('reads take ?budgetId=: missing means the default budget', async () => {
    await setup();
    const names = async (q: string) =>
      (await get(`/v1/accounts${q}`)).body.data.map((a: { Name: string }) => a.Name);
    expect(await names('')).toEqual(['Checking']);
    expect(await names(`?budgetId=${home}`)).toEqual(['Checking']);
    expect(await names(`?budgetId=${trip}`)).toEqual(['Travel card']);
    const cats = (await get(`/v1/categories?budgetId=${trip}`)).body.data;
    expect(cats.some((c: { ID: number }) => c.ID === tripCat)).toBe(true);
  });

  it.each([
    ['a budget of another space', () => String(foreign)],
    ['an unknown id', () => '9999'],
    ['not a number', () => 'trip'],
  ])('%s ⇒ 404 budget_not_found, for reads and writes', async (_what, id) => {
    await setup();
    expect(await get(`/v1/accounts?budgetId=${id()}`)).toEqual({
      status: 404,
      body: { error: 'budget_not_found' },
    });
    const w = await write(
      'POST',
      `/v1/transactions?budgetId=${id()}`,
      { accountId: homeAcct, date: '2026-12-01', outflow: 1000 },
      'key-budget-404-000001'
    );
    expect(w).toEqual({ status: 404, body: { error: 'budget_not_found' } });
    expect(specs).toHaveLength(0);
  });

  it('a write with ?budgetId= lands in that budget; its ids are checked against it', async () => {
    await setup();
    const add = { accountId: tripAcct, categoryId: tripCat, date: '2026-12-01', outflow: 2500 };
    expect(
      (await write('POST', `/v1/transactions?budgetId=${trip}`, add, 'key-trip-add-0000001')).status
    ).toBe(202);
    expect(specs[0]).toMatchObject({
      op: 'transactions.add',
      payload: { budgetId: trip, accountId: tripAcct },
    });
    // the same body for the default budget: the account is not in it
    const r = await write('POST', '/v1/transactions', add, 'key-trip-add-0000002');
    expect(r).toMatchObject({ status: 422, body: { error: 'schema', field: 'accountId' } });
    // the generic op endpoint forces the chosen budget too
    expect(
      (
        await write(
          'POST',
          `/v1/ops/payees.add?budgetId=${trip}`,
          { name: 'Hotel' },
          'key-trip-payee-00001'
        )
      ).status
    ).toBe(202);
    expect(specs[1]).toMatchObject({
      op: 'payees.add',
      payload: { budgetId: trip, name: 'Hotel' },
    });
  });

  it('the same key sent for another budget is key_reuse', async () => {
    await setup();
    const key = 'key-reuse-budget-0001';
    const body = { name: 'Shop' };
    expect((await write('POST', `/v1/ops/payees.add?budgetId=${trip}`, body, key)).status).toBe(
      202
    );
    expect(await write('POST', '/v1/ops/payees.add', body, key)).toEqual({
      status: 422,
      body: { error: 'key_reuse' },
    });
    expect(await write('POST', `/v1/ops/payees.add?budgetId=${home}`, body, key)).toEqual({
      status: 422,
      body: { error: 'key_reuse' },
    });
    // the same request again is not key_reuse
    expect((await write('POST', `/v1/ops/payees.add?budgetId=${trip}`, body, key)).status).toBe(
      202
    );
  });
});
