import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceManager, type Services } from '@budgero/core/browser';
import type { DatabaseAdapter } from '@budgero/core/database/interface.js';
import { asMilli, ZERO_MILLI } from '@budgero/core/money/index.js';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { ADMIN, apiFixture, READ, type Fixture } from './api-fixture.js';

let db: unknown;
let s: Services;
let mine: number;
let other: number;
let acct: number;
let cat: number;
let f: Fixture;

beforeAll(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  db = await createHeadlessDatabase();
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
  mine = await budget('Mine');
  other = await budget('Other');
  expect(mine).toBe(1); // CONFIG.budgetId
  acct = (await s.accounts.createAccount('Checking', mine, 'checking', 'EUR', ZERO_MILLI)).ID;
  await s.accounts.createAccount('Foreign', other, 'checking', 'EUR', ZERO_MILLI);
  cat = s.categories.getAllCategories(mine).find((c) => c.Name === 'Groceries')!.ID;
  for (const [day, out] of [
    ['2026-11-01', 1000],
    ['2026-11-10', 2000],
    ['2026-11-20', 3000],
    ['2026-11-30', 4000],
  ] as const) {
    await s.transactions.addTransaction(
      ZERO_MILLI,
      asMilli(out),
      acct,
      cat,
      mine,
      day,
      `t${day}`,
      '',
      'Shop'
    );
  }
  vi.restoreAllMocks();
});
afterAll(() => {
  db = undefined;
});
beforeEach(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  f = await apiFixture({ state: 'live', db });
});
afterEach(async () => {
  await f.close();
  vi.restoreAllMocks();
});

const get = async (path: string, token = READ) => {
  const res = await f.req('GET', path, token);
  return { status: res.status, body: await res.json() };
};

describe('reads', () => {
  it("/v1/accounts returns only budgetId's accounts", async () => {
    const { status, body } = await get('/v1/accounts');
    expect(status).toBe(200);
    expect(body.data.map((a: { Name: string }) => a.Name)).toEqual(['Checking']);
  });

  it('/v1/categories and /v1/category-groups are scoped to budgetId', async () => {
    const cats = (await get('/v1/categories')).body.data as { BudgetID: number }[];
    const groups = (await get('/v1/category-groups')).body.data as { BudgetID: number }[];
    expect(cats.length).toBeGreaterThan(0);
    expect(groups.length).toBeGreaterThan(0);
    expect(new Set([...cats, ...groups].map((x) => x.BudgetID))).toEqual(new Set([mine]));
  });

  it('/v1/payees lists the budget payees', async () => {
    expect((await get('/v1/payees')).body.data.map((p: { Name: string }) => p.Name)).toContain(
      'Shop'
    );
  });

  it('/v1/transactions?since=&until= filters inclusive', async () => {
    const { body } = await get('/v1/transactions?since=2026-11-10&until=2026-11-20');
    expect(body.data.map((t: { Date: string }) => t.Date).sort()).toEqual([
      '2026-11-10',
      '2026-11-20',
    ]);
    expect(
      body.data.every((t: { OutflowConverted: number }) => Number.isInteger(t.OutflowConverted))
    ).toBe(true);
  });

  it('/v1/transactions filters by account, category, payee, and paginates', async () => {
    const all = (await get(`/v1/transactions?account=${acct}&category=${cat}&payee=Shop`)).body
      .data;
    expect(all.filter((t: { Payee?: string }) => t.Payee === 'Shop')).toHaveLength(4);
    const page = (await get(`/v1/transactions?payee=Shop&limit=2&offset=1`)).body.data;
    expect(page).toHaveLength(2);
    expect((await get('/v1/transactions?payee=Nobody')).body.data).toEqual([]);
  });

  it('limit 5000 ⇒ clamped to 1000; default 100', async () => {
    for (let i = 0; i < 1001; i++)
      await s.transactions.addTransaction(
        ZERO_MILLI,
        asMilli(1),
        acct,
        cat,
        mine,
        '2025-01-01',
        '',
        '',
        'Bulk'
      );
    expect((await get('/v1/transactions?payee=Bulk&limit=5000')).body.data).toHaveLength(1000);
    expect((await get('/v1/transactions?payee=Bulk')).body.data).toHaveLength(100);
    expect((await get('/v1/transactions?payee=Bulk&offset=1000')).body.data).toHaveLength(1);
  }, 30_000);

  it('bad query values ⇒ 422 schema with the field', async () => {
    for (const [q, field] of [
      ['limit=0', 'limit'],
      ['limit=x', 'limit'],
      ['offset=-1', 'offset'],
      ['since=2026-1-1', 'since'],
      ['since=2026-02-31', 'since'], // not a calendar day: once matched everything
      ['until=2026-04-31', 'until'],
      ['since=2026-11-20&until=2026-11-10', 'until'], // since after until: once an empty list
      ['cleared=maybe', 'cleared'],
      ['account=abc', 'account'],
    ]) {
      const { status, body } = await get(`/v1/transactions?${q}`);
      expect(status, q).toBe(422);
      expect(body, q).toMatchObject({ error: 'schema', field });
      expect(typeof body.message).toBe('string');
    }
    expect((await get('/v1/transactions?since=2026-11-10&until=2026-11-10')).status).toBe(200);
  });

  it('payee matches a case-insensitive part of the payee, or "Transfer: <account>" of a transfer row', async () => {
    const savings = (await s.accounts.createAccount('Savings', mine, 'savings', 'EUR', ZERO_MILLI))
      .ID;
    await s.transactions.addTransaction(
      ZERO_MILLI,
      asMilli(500),
      acct,
      0,
      mine,
      '2026-11-15',
      '',
      'tid-p',
      ''
    );
    await s.transactions.addTransaction(
      asMilli(500),
      ZERO_MILLI,
      savings,
      0,
      mine,
      '2026-11-15',
      '',
      'tid-p',
      ''
    );
    const payees = async (q: string) =>
      (
        (await get(`/v1/transactions?payee=${encodeURIComponent(q)}`)).body.data as {
          Payee?: string;
          TransferAccountName?: string;
        }[]
      ).map((t) => t.Payee || `Transfer: ${t.TransferAccountName}`);
    expect(await payees('sho')).toEqual(['Shop', 'Shop', 'Shop', 'Shop']);
    expect(await payees('transfer: savings')).toEqual(['Transfer: Savings']);
    expect((await payees('Transfer')).sort()).toEqual(['Transfer: Checking', 'Transfer: Savings']);
  });

  it('a transaction list carries page {total, limit, offset, hasMore}', async () => {
    const r = (await get(`/v1/transactions?payee=Shop&limit=2&offset=1`)).body;
    expect(r.page).toEqual({ total: 4, limit: 2, offset: 1, hasMore: true });
    expect((await get(`/v1/transactions?payee=Shop&limit=2&offset=2`)).body.page.hasMore).toBe(
      false
    );
    expect((await get('/v1/transactions?payee=Nobody')).body.page).toEqual({
      total: 0,
      limit: 100,
      offset: 0,
      hasMore: false,
    });
  });

  it('a split row carries its lines (category, amounts, memo); plain rows have no splits', async () => {
    const dining = s.categories
      .getAllCategories(mine)
      .find((c) => c.Name !== 'Groceries' && c.Name !== 'Income' && c.Name !== 'Uncategorized')!;
    await s.transactions.addTransaction(
      ZERO_MILLI,
      asMilli(70000),
      acct,
      cat,
      mine,
      '2026-10-25',
      '',
      '',
      'Pizzeria'
    );
    const parent = (await get('/v1/transactions?payee=Pizzeria')).body.data[0].ID;
    await s.splits.upsertSplits(parent, [
      {
        CategoryID: cat,
        InflowConverted: ZERO_MILLI,
        OutflowConverted: asMilli(35000),
        Memo: '',
        OrderIndex: 0,
      },
      {
        CategoryID: dining.ID,
        InflowConverted: ZERO_MILLI,
        OutflowConverted: asMilli(35000),
        Memo: 'Marco',
        OrderIndex: 1,
      },
    ]);
    const [row] = (await get('/v1/transactions?payee=Pizzeria')).body.data;
    expect(row.Category).toBe('Split');
    expect(row.splits).toEqual([
      {
        categoryId: cat,
        category: 'Groceries',
        transferAccountId: null,
        outflow: 35000,
        inflow: 0,
        memo: '',
        payee: '',
      },
      {
        categoryId: dining.ID,
        category: dining.Name,
        transferAccountId: null,
        outflow: 35000,
        inflow: 0,
        memo: 'Marco',
        payee: '',
      },
    ]);
    expect((await get(`/v1/transactions/${parent}`)).body.data.splits).toHaveLength(2);
    expect((await get('/v1/transactions?payee=Shop')).body.data[0].splits).toBeUndefined();
  });

  it('/v1/transactions/{id}: found in budget, 404 otherwise', async () => {
    const [first] = (await get('/v1/transactions?limit=1')).body.data;
    expect((await get(`/v1/transactions/${first.ID}`)).body.data.ID).toBe(first.ID);
    expect((await get('/v1/transactions/999999')).status).toBe(404);
    expect((await get('/v1/transactions/abc')).status).toBe(404);
  });

  it('/v1/months/2026-11 has ready to assign and per-category assigned/activity/available in milliunits', async () => {
    const { status, body } = await get('/v1/months/2026-11');
    expect(status).toBe(200);
    expect(Number.isInteger(body.data.readyToAssign.readyToAssign)).toBe(true);
    const row = body.data.categories.find((r: { CategoryID: number }) => r.CategoryID === cat);
    expect(row.Activity).toBe(-10000);
    for (const k of ['Assigned', 'Activity', 'Available'])
      expect(Number.isInteger(row[k])).toBe(true);
    expect((await get('/v1/months/2026-13')).status).toBe(422);
  });

  it('/v1/recurring answers', async () => {
    expect((await get('/v1/recurring')).body.data).toEqual([]);
  });
});

describe('status', () => {
  it('/v1/status has exactly this field set', async () => {
    const { body } = await get('/v1/status', ADMIN);
    expect(Object.keys(body).sort()).toEqual([
      'bundledVersion',
      'cursor',
      'last_exit',
      'last_nack',
      'live_since',
      'outbox_divergent',
      'outbox_size',
      'quarantined',
      'reason',
      'restores_inproc_24h',
      'rules_in_budget',
      'serverVersion',
      'stale',
      'state',
      'versions',
    ]);
    expect(body.versions).toEqual({ server: null, bundled: 'dev' });
    expect(body).toMatchObject({ serverVersion: null, bundledVersion: 'dev' });
    expect(body.cursor).toBe(42);
    expect(body.rules_in_budget).toBe(0);
  });

  it('rules_in_budget counts the enabled continuous rules of the budget', async () => {
    s.rules.createRule({
      budgetId: mine,
      name: 'r',
      conditions: [],
      actions: [],
      mode: 'continuous',
    } as never);
    expect((await get('/v1/status', ADMIN)).body.rules_in_budget).toBe(1);
  });
});
