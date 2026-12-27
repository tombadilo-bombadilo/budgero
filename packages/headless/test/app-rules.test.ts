// The web app's input rules on the REST write routes (src/writes/app-rules.ts): amounts fit the currency,
// no money parked in categories the planning view does not show, Transfers only where the app offers it,
// and refusals that say why.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '@budgero/core/browser';
import { asMilli, ZERO_MILLI } from '@budgero/core/money/index.js';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { servicesFor } from '../src/platform/services.js';
import { amountPrecision } from '../src/writes/app-rules.js';
import { Verdicts } from '../src/writes/verdict.js';
import { WriteEngine, type WriteRequest } from '../src/writes/engine.js';
import { apiFixture, CONFIG, WRITE, type Fixture } from './api-fixture.js';
import { installFxStub } from './direct-ops.js';

const M = '2026-11';
let db: unknown;
let s: Services;
let budgetId: number;
let usd: number; // budget currency
let jpy: number;
let btc: number;
let savings: number;
let tracking: number; // off-budget
let groceries: number;
let income: number;
let transfers: number;
let uncategorized: number;
let tx: number;
let leg: number; // on-budget ↔ on-budget transfer leg
let offLeg: number; // on-budget leg of a transfer to the off-budget account
let n = 0;
let f: Fixture | undefined;
let executed: WriteRequest[];
let run: () => Promise<{ result: unknown }>;
const diag = {
  cursor: 0,
  catchUpInProgress: false,
  pendingCount: 0,
  connected: true,
  receiveIdle: true,
};

beforeAll(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  installFxStub();
  db = await createHeadlessDatabase();
  s = servicesFor(db as object);
  budgetId = await s.budgets.createBudget({
    name: 'B',
    display_currency: 'USD',
    badge_icon: 'x',
    number_format: 'en-US',
    create_default_categories: true,
  });
  const account = async (name: string, cur: string, type = 'checking', onBudget?: boolean) =>
    (await s.accounts.createAccount(name, budgetId, type, cur, ZERO_MILLI, undefined, onBudget)).ID;
  usd = await account('Checking', 'USD');
  jpy = await account('Yen', 'JPY');
  btc = await account('Wallet', 'BTC');
  savings = await account('Savings', 'USD', 'savings');
  tracking = await account('Brokerage', 'USD', 'investment', false);
  const cats = s.categories.getAllCategories(budgetId);
  const id = (name: string) => cats.find((c) => c.Name === name)!.ID;
  groceries = id('Groceries');
  income = id('Income');
  transfers = id('Transfers');
  uncategorized = id('Uncategorized');
  const add = (inflow: number, outflow: number, acct: number, cat: number, tid = '') =>
    s.transactions.addTransaction(
      asMilli(inflow),
      asMilli(outflow),
      acct,
      cat,
      budgetId,
      '2026-11-05',
      '',
      tid,
      ''
    );
  await add(1_000_000, 0, usd, income); // income: Ready to Assign 1000.00
  tx = await add(0, 10_000, usd, groceries);
  leg = await add(0, 5_000, usd, transfers, 'tid-on');
  await add(5_000, 0, savings, transfers, 'tid-on');
  offLeg = await add(0, 7_000, usd, transfers, 'tid-off');
  await add(7_000, 0, tracking, transfers, 'tid-off');
  // money parked in Income before the check existed: can only be set back to 0
  s.monthlyBudgets.upsertMonthlyAssignment(income, asMilli(20_000), M, budgetId);
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  installFxStub();
  executed = [];
  run = async () => {
    throw new Error('prepare failed');
  };
});
afterEach(async () => {
  await f?.close();
  f = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => {
  db = undefined;
});

async function setup(allowDestructive = false): Promise<Fixture> {
  const fx = await apiFixture({
    state: 'live',
    db,
    over: { config: { ...CONFIG, budgetId, readOnly: false, allowDestructive } },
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
    run: () => run(),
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
const send = async (method: string, path: string, body?: unknown) => {
  const fx = f ?? (await setup());
  const r = await fx.req(method, path, WRITE, undefined, {
    headers: { 'idempotency-key': `key-app-rules-${String(++n).padStart(6, '0')}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};
/** 422 schema on `field` with a message matching `msg`, and nothing handed to the engine. */
async function refused(
  p: Promise<{ status: number; body: Record<string, unknown> }>,
  field: string,
  msg: RegExp
) {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(422);
  expect(r.body).toMatchObject({ error: 'schema', field });
  expect(String(r.body.message)).toMatch(msg);
  expect(executed).toHaveLength(0);
}
/** Passed every check: the engine got it (its fake pipeline then fails it). */
async function passes(p: Promise<{ status: number; body: Record<string, unknown> }>) {
  const r = await p;
  expect(r.body.error, JSON.stringify(r.body)).not.toBe('schema');
  expect(executed).toHaveLength(1);
  executed = [];
}
const tx1 = (o: Record<string, unknown>) => ({ accountId: usd, date: '2026-11-06', ...o });

describe('amounts fit the currency (finding 1)', () => {
  it('precision per currency: fiat at most 2 decimals (JPY none), crypto any stored unit', () => {
    expect(amountPrecision('USD')).toEqual({ code: 'USD', decimals: 2, step: 10 });
    expect(amountPrecision('JPY')).toEqual({ code: 'JPY', decimals: 0, step: 1000 });
    expect(amountPrecision('KWD').decimals).toBe(2); // the app's amount cells commit 2 decimals
    expect(amountPrecision('btc')).toEqual({ code: 'BTC', decimals: 8, step: 1 });
  });

  it('a transaction amount with a fraction of a cent ⇒ 422 with the currency rule', async () => {
    await refused(
      send('POST', '/v1/transactions', tx1({ outflow: 1005 })),
      'outflow',
      /USD amounts have at most 2 decimals/
    );
    await refused(
      send('POST', '/v1/transactions', tx1({ accountId: jpy, inflow: 1500 })),
      'inflow',
      /JPY amounts are whole numbers/
    );
    await passes(send('POST', '/v1/transactions', tx1({ outflow: 1010 })));
    await passes(send('POST', '/v1/transactions', tx1({ accountId: btc, outflow: 1 }))); // 1 sat
  });

  it('each transfer leg in its own account currency', async () => {
    const t = (src: number, dst: number) => ({
      source: { accountId: usd, date: '2026-11-06', outflow: src },
      destination: { accountId: jpy, date: '2026-11-06', inflow: dst },
    });
    await refused(send('POST', '/v1/transfers', t(1005, 1000)), 'source.outflow', /USD/);
    await refused(send('POST', '/v1/transfers', t(1000, 1500)), 'destination.inflow', /JPY/);
    await passes(send('POST', '/v1/transfers', t(1000, 150_000)));
  });

  it('PATCH amounts are the account’s own (native), checked in its currency; a move in the same request uses the new account', async () => {
    await refused(
      send('PATCH', `/v1/transactions/${tx}`, { outflow: 12_345 }),
      'outflow',
      /USD amounts have at most 2 decimals/
    );
    await passes(send('PATCH', `/v1/transactions/${tx}`, { outflow: 12_340 }));
    expect(executed).toEqual([]);
    await refused(
      send('PATCH', `/v1/transactions/${tx}`, { accountId: jpy, outflow: 12_340 }),
      'outflow',
      /JPY/
    );
    await passes(send('PATCH', `/v1/transactions/${tx}`, { outflow: 12_340 }));
  });

  it('assignments and moves in the budget currency', async () => {
    await refused(
      send('PUT', `/v1/months/${M}/categories/${groceries}/assigned`, { amount: 5 }),
      'amount',
      /USD amounts have at most 2 decimals/
    );
    await refused(
      send('POST', `/v1/months/${M}/move`, { from: 'rta', to: groceries, amount: 5 }),
      'amount',
      /USD/
    );
    await refused(
      send('POST', '/v1/ops/monthlyBudgets.upsertAssignment', {
        categoryId: groceries,
        amount: 5,
        month: M,
      }),
      'amount',
      /USD/
    );
    await passes(send('PUT', `/v1/months/${M}/categories/${groceries}/assigned`, { amount: 50 }));
  });
});

describe('assignments only to planning-view categories (finding 2)', () => {
  it('Income, Transfers and Uncategorized take no assignment; the message says why', async () => {
    for (const cat of [income, transfers, uncategorized])
      await refused(
        send('PUT', `/v1/months/${M}/categories/${cat}/assigned`, { amount: 10_000 }),
        'categoryId',
        /is not a budget category/
      );
    await refused(
      send('POST', '/v1/ops/monthlyBudgets.upsertAssignment', {
        categoryId: transfers,
        amount: 10_000,
        month: M,
      }),
      'categoryId',
      /Transfers is not a budget category/
    );
  });

  it('a stuck amount can be set back to 0 (the message says so); 0 where nothing is assigned is refused', async () => {
    await refused(
      send('PUT', `/v1/months/${M}/categories/${income}/assigned`, { amount: 10_000 }),
      'categoryId',
      /Only setting its existing assignment back to 0 is allowed/
    );
    await passes(send('PUT', `/v1/months/${M}/categories/${income}/assigned`, { amount: 0 }));
    await refused(
      send('PUT', `/v1/months/${M}/categories/${transfers}/assigned`, { amount: 0 }),
      'categoryId',
      /not a budget category/
    );
  });

  it('move to or from a system category ⇒ 422 naming it; a credit card payment category is a row and stays assignable', async () => {
    await refused(
      send('POST', `/v1/months/${M}/move`, { from: 'rta', to: transfers, amount: 1000 }),
      'to',
      /Transfers is not a budget category/
    );
    await refused(
      send('POST', `/v1/months/${M}/move`, { from: income, to: groceries, amount: 1000 }),
      'from',
      /Income is not a budget category.*set its assignment to 0/
    );
    const card = (await s.accounts.createAccount('Visa', budgetId, 'credit', 'USD', ZERO_MILLI)).ID;
    const payment = s.monthlyBudgets
      .getMonthlyBudget(M, budgetId)
      .find((r) => r.Category === 'Visa' || r.CategoryGroup.toLowerCase().includes('credit'));
    expect(payment, 'the card has a payment row').toBeDefined();
    await passes(
      send('PUT', `/v1/months/${M}/categories/${payment!.CategoryID}/assigned`, { amount: 1000 })
    );
    expect(card).toBeGreaterThan(0);
  });
});

describe('the Transfers category only where the app offers it (finding 4)', () => {
  it('a plain transaction (add, PATCH, split line) cannot be put in Transfers; Income can (refunds)', async () => {
    await refused(
      send('POST', '/v1/transactions', tx1({ outflow: 5000, categoryId: transfers })),
      'categoryId',
      /cannot be put in Transfers/
    );
    await refused(
      send('PATCH', `/v1/transactions/${tx}`, { categoryId: transfers }),
      'categoryId',
      /Transfers/
    );
    await refused(
      send(
        'POST',
        '/v1/transactions',
        tx1({ outflow: 5000, splits: [{ categoryId: transfers, outflow: 5000 }] })
      ),
      'splits.0.categoryId',
      /Transfers/
    );
    await passes(send('POST', '/v1/transactions', tx1({ outflow: 5000, categoryId: income })));
  });

  it('a split line transferring to an off-budget account may use Transfers; to an on-budget one it may not', async () => {
    await passes(
      send(
        'POST',
        '/v1/transactions',
        tx1({
          outflow: 5000,
          splits: [{ categoryId: transfers, transferAccountId: tracking, outflow: 5000 }],
        })
      )
    );
    await refused(
      send(
        'POST',
        '/v1/transactions',
        tx1({
          outflow: 5000,
          splits: [{ categoryId: transfers, transferAccountId: savings, outflow: 5000 }],
        })
      ),
      'splits.0.categoryId',
      /Transfers/
    );
  });

  it('a split line paying an on-budget loan takes any category: core puts it in the linked one', async () => {
    const loan = (
      await s.accounts.createAccount('Loan', budgetId, 'loan', 'USD', asMilli(-100_000))
    ).ID;
    for (const categoryId of [transfers, groceries]) {
      await passes(
        send(
          'POST',
          '/v1/transactions',
          tx1({ outflow: 5000, splits: [{ categoryId, transferAccountId: loan, outflow: 5000 }] })
        )
      );
    }
  });

  it('transfers: no category between two budget accounts; the on-budget leg of an off-budget transfer may pick one', async () => {
    const t = (dst: number, src: Record<string, unknown>, d: Record<string, unknown> = {}) => ({
      source: { accountId: usd, date: '2026-11-06', outflow: 1000, ...src },
      destination: { accountId: dst, date: '2026-11-06', inflow: 1000, ...d },
    });
    await refused(
      send('POST', '/v1/transfers', t(savings, { categoryId: groceries })),
      'source.categoryId',
      /has no category/
    );
    await refused(
      send('POST', '/v1/transfers', t(tracking, {}, { categoryId: groceries })),
      'destination.categoryId',
      /on-budget/
    );
    await passes(send('POST', '/v1/transfers', t(tracking, { categoryId: groceries })));
    await passes(send('POST', '/v1/transfers', t(savings, { categoryId: transfers })));
  });
});

describe('errors that say what happened (finding 10)', () => {
  it('an unknown id names the kind and the id', async () => {
    await refused(
      send('PATCH', '/v1/transactions/999999', { memo: 'x' }),
      'id',
      /^no transaction 999999$/
    );
    await refused(
      send('POST', '/v1/transactions', tx1({ accountId: 999_998, outflow: 10 })),
      'accountId',
      /^no account 999998$/
    );
    await refused(
      send('POST', '/v1/transactions', tx1({ categoryId: 999_997, outflow: 10 })),
      'categoryId',
      /^no category 999997$/
    );
  });

  it('a transfer leg between budget accounts takes no category; an off-budget transfer leg may', async () => {
    await refused(
      send('PATCH', `/v1/transactions/${leg}`, { categoryId: groceries }),
      'categoryId',
      /one side of a transfer between two budget accounts/
    );
    await passes(send('PATCH', `/v1/transactions/${offLeg}`, { categoryId: groceries }));
  });

  it('a transfer leg moved to the other leg’s account, or anywhere, says why', async () => {
    await refused(
      send('PATCH', `/v1/transactions/${leg}`, { accountId: savings }),
      'accountId',
      /a transfer needs two different accounts/
    );
    await refused(
      send('PATCH', `/v1/transactions/${leg}`, { accountId: jpy }),
      'accountId',
      /cannot move to another account on its own/
    );
  });

  it('a failed op carries core’s reason', async () => {
    run = async () => {
      throw Object.assign(new Error('Category must belong to the transaction budget.'), {
        name: 'ValidationError',
      });
    };
    const r = await send('PATCH', `/v1/transactions/${tx}`, { memo: 'x' });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({
      error: 'failed',
      reason: 'Category must belong to the transaction budget.',
    });
  });

  it('an internal error’s message is not passed on', async () => {
    run = async () => {
      throw new Error('SQLITE_CONSTRAINT: secret');
    };
    const r = await send('PATCH', `/v1/transactions/${tx}`, { memo: 'x' });
    expect(r.body.error).toBe('failed');
    expect(r.body.reason).toBeUndefined();
  });
});

describe('DELETE lists every deleted row (finding 11)', () => {
  it('a transfer leg ⇒ deleted: both legs; a plain row ⇒ deleted: [it]; a retry answers the same', async () => {
    await setup(true);
    run = async () => ({ result: null });
    const partner = s.transactions
      .getTransactionsByTransferID('tid-on')
      .find((t) => t.ID !== leg)!.ID;
    const key = 'key-app-rules-delete-0001';
    const del = async (id: number, k: string) => {
      const p = f!.req('DELETE', `/v1/transactions/${id}`, WRITE, undefined, {
        headers: { 'idempotency-key': k },
      });
      // no server here: nothing acks, so answer the in-flight request now (202 pending) instead of after 30 s
      await vi.waitFor(() => expect(executed.length).toBeGreaterThan(0));
      await f!.ctx.writes!.answerInFlight();
      const r = await p;
      executed = [];
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    const first = await del(leg, key);
    expect(first.status).toBe(202);
    expect(first.body.deleted).toEqual([leg, partner].sort((a, b) => a - b));
    expect((await del(tx, 'key-app-rules-delete-0002')).body.deleted).toEqual([tx]);
    // a retry is answered from the ledger record, which kept the list
    expect(f!.ctx.ledger!.byKey(key)!.generated.deleted).toEqual(first.body.deleted);
  });
});
