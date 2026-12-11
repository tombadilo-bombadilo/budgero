// The owner's MCP QA findings, against a fake worker that answers as the headless does.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { ApiClient } from '../src/api.js';
import { buildMcpServer, type McpContext } from '../src/mcp/tools.js';
import type { ProfileMeta } from '../src/profile.js';

const META: ProfileMeta = {
  apiUrl: 'https://my.budgero.app/api/v1',
  spaceId: 's',
  spaceName: 'Household',
  budgetId: 1,
  budgetName: 'My budget', // the name at pairing; renamed in the app since
  keyName: 'Agent',
  rights: 'write',
  allowDestructive: true,
  connectedAt: '2026-12-07T00:00:00Z',
};

const TX = (id: number, payee: string) => ({
  ID: id,
  Date: '2026-12-01',
  CategoryID: 101,
  Category: 'Groceries',
  Memo: '',
  Payee: payee,
  Reconciled: false,
  InflowConverted: 0,
  OutflowConverted: 1000,
  InflowNative: 0,
  OutflowNative: 1000,
  AccountID: 1,
  Account: 'Checking',
});

const READS: Record<string, unknown> = {
  '/v1/budgets': [
    { id: 1, name: 'Home (renamed)', currency: 'USD', isDefault: true },
    { id: 2, name: 'Vacation', currency: 'EUR', isDefault: false },
  ],
  '/v1/accounts': [
    {
      ID: 1,
      Name: 'Checking',
      Currency: 'USD',
      Type: 'Checking',
      BalanceNative: 150_000,
      FutureImpactNative: -50_000, // a 50.00 payment dated next week
      UnclearedNative: 10_000,
      OnBudget: true,
    },
    {
      ID: 2,
      Name: 'Wallet',
      Currency: 'BTC',
      Type: 'Cash',
      BalanceNative: 150_000_000,
      OnBudget: false,
    },
  ],
  '/v1/category-groups': [
    { ID: 11, Name: 'Everyday', Position: 1 },
    { ID: 12, Name: 'Income', Position: 0 },
  ],
  '/v1/categories': [
    { ID: 101, Name: 'Groceries', CategoryGroupID: 11, Position: 1 },
    { ID: 103, Name: 'Income', CategoryGroupID: 12, Position: 1 },
  ],
};

const month = (mode: 'cumulative' | 'monthly', m: string) => ({
  month: m,
  categories: [
    {
      Category: 'Groceries',
      CategoryID: 101,
      CategoryGroup: 'Everyday',
      CategoryGroupID: 11,
      Assigned: 300_000,
      Activity: -12_500,
      Available: 287_500,
    },
  ],
  readyToAssign:
    mode === 'cumulative'
      ? {
          mode,
          month: '2026-12-07',
          income: 2_000_000,
          assignments: 1_200_000,
          futureAssignments: 0,
          offBudgetTransfers: 0,
          inBudgetTransfers: 0,
          debtInflows: 0,
          revaluations: 0,
          priorCashOverspend: 0,
          readyToAssign: 800_000,
        }
      : {
          mode,
          month: m,
          income: m === '2026-11' ? 1_000_000 : 2_000_000,
          assignments: 1_200_000,
          futureAssignments: 0,
          offBudgetTransfers: 0,
          inBudgetTransfers: 0,
          debtInflows: 0,
          revaluations: 0,
          priorCashOverspend: 50_000,
          readyToAssign: m === '2026-11' ? -250_000 : 750_000,
        },
});

function fake(opts: { mode?: 'cumulative' | 'monthly' } = {}) {
  const requests: { method: string; path: string; query: URLSearchParams; body: unknown }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, path: u.pathname, query: u.searchParams, body });
    if (method === 'GET') {
      if (u.pathname === '/v1/transactions') {
        const all = [TX(1, 'Lidl'), TX(2, 'Lidl'), TX(3, 'Lidl')];
        const limit = Number(u.searchParams.get('limit'));
        const offset = Number(u.searchParams.get('offset') ?? 0);
        return Response.json({
          data: all.slice(offset, offset + limit),
          stale: false,
          page: { total: 3, limit, offset, hasMore: offset + limit < 3 },
        });
      }
      if (u.pathname === '/v1/transactions/9999')
        return Response.json({ error: 'not_found' }, { status: 404 });
      const m = /^\/v1\/months\/(.+)$/.exec(u.pathname);
      if (m) return Response.json({ data: month(opts.mode ?? 'cumulative', m[1]!), stale: false });
      return Response.json({ data: READS[u.pathname] ?? [], stale: false });
    }
    if (u.pathname.endsWith('/assigned') && body.amount > 5_000_000)
      return Response.json(
        {
          error: 'schema',
          field: 'allowOverAssign',
          message: 'assignment exceeds Ready to Assign',
        },
        { status: 422 }
      );
    if (u.pathname === '/v1/transactions/7')
      return Response.json(
        {
          error: 'failed',
          mutationIds: ['hdl_1'],
          reason: 'Account must belong to the transaction budget.',
        },
        { status: 422 }
      );
    if (method === 'DELETE')
      return Response.json({ mutationIds: ['hdl_1'], results: [null], deleted: [11, 12] });
    return Response.json({ mutationIds: ['hdl_1'], results: [{ id: 42 }] });
  }) as typeof fetch;
  const client = new ApiClient({
    baseUrl: () => 'http://127.0.0.1:1',
    token: 't'.repeat(20),
    fetcher,
    sleep: async () => {},
  });
  return { client, requests };
}

async function connect(o: Parameters<typeof fake>[0] = {}, meta: Partial<ProfileMeta> = {}) {
  const api = fake(o);
  const ctx: McpContext = {
    meta: { ...META, ...meta },
    client: api.client,
    ensureReady: async () => {},
    version: 'test',
  };
  const server = buildMcpServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]!.text;
    return { isError: Boolean(r.isError), text, json: r.isError ? undefined : JSON.parse(text) };
  };
  const writes = () => api.requests.filter((r) => r.method !== 'GET');
  return { client, call, writes, requests: api.requests };
}

const lastTxRequest = (rs: { path: string; query: URLSearchParams }[]) =>
  rs.filter((r) => r.path === '/v1/transactions').at(-1)!;

describe('MCP QA findings', () => {
  it('1: amounts must fit the currency; nothing is sent when they do not', async () => {
    const { call, writes } = await connect();
    let r = await call('add_transaction', {
      account: 'Checking',
      amount: 1.005,
      date: '2026-12-06',
    });
    expect(r).toMatchObject({ isError: true, text: 'USD amounts have at most 2 decimals' });
    r = await call('assign_to_category', { category: 'Groceries', amount: '0.005' });
    expect(r.text).toBe('USD amounts have at most 2 decimals');
    expect(writes()).toEqual([]);
    // crypto: 8 decimals, stored at 1e8 per unit
    r = await call('add_transaction', {
      account: 'Wallet',
      amount: '0.00012345',
      date: '2026-12-06',
    });
    expect(r.isError).toBe(false);
    expect(writes()[0]!.body).toMatchObject({ accountId: 2, outflow: 12_345 });
  });

  it('3+5: get_ready_to_assign and get_budget_month say the mode; cumulative is the same in every month', async () => {
    const { call } = await connect({ mode: 'cumulative' });
    const nov = (await call('get_ready_to_assign', { month: '2026-11' })).json;
    const dec = (await call('get_ready_to_assign', { month: '2026-12' })).json;
    expect(nov).toMatchObject({ mode: 'cumulative', readyToAssign: 800, budget: { id: 1 } });
    expect(nov.explanation).toMatch(/same in every month/);
    expect(dec.readyToAssign).toBe(nov.readyToAssign);
    expect(nov.breakdown).toEqual([
      { label: 'Income (all time, up to today)', amount: 2000 },
      { label: 'Assigned to categories (all months)', amount: -1200 },
    ]);
    const month = (await call('get_budget_month', { month: '2026-11' })).json;
    expect(month).toMatchObject({ budget: { id: 1, name: 'Home (renamed)' }, mode: 'cumulative' });
    expect(month.explanation).toMatch(/Cumulative mode/);
  });

  it('3+5: monthly mode moves with the month and shows last month’s overspending', async () => {
    const { call } = await connect({ mode: 'monthly' });
    const nov = (await call('get_ready_to_assign', { month: '2026-11' })).json;
    const dec = (await call('get_ready_to_assign', { month: '2026-12' })).json;
    expect(nov.mode).toBe('monthly');
    expect(nov.readyToAssign).toBe(-250);
    expect(dec.readyToAssign).toBe(750);
    expect(dec.explanation).toMatch(/through 2026-12/);
    expect(dec.breakdown).toContainEqual({ label: "Last month's overspending", amount: -50 });
    expect(dec.breakdown.reduce((n: number, l: { amount: number }) => n + l.amount, 0)).toBe(750);
  });

  it('6: the over-assign refusal names the tool parameter, not a CLI flag', async () => {
    const { call } = await connect();
    const r = await call('assign_to_category', { category: 'Groceries', amount: 9000 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch('set allowOverAssign: true');
    expect(r.text).not.toMatch('--allow');
  });

  it('7: the payee filter is passed on as typed (the worker matches parts and transfer rows)', async () => {
    const { call, requests } = await connect();
    await call('list_transactions', { payee: 'transfer: sav' });
    expect(lastTxRequest(requests).query.get('payee')).toBe('transfer: sav');
  });

  it('8: impossible dates and since after until are refused before any request', async () => {
    const { call, requests } = await connect();
    const before = requests.length;
    expect((await call('list_transactions', { since: '2026-02-31' })).text).toMatch(
      'invalid since date "2026-02-31"'
    );
    expect(
      (await call('list_transactions', { since: '2026-03-02', until: '2026-03-01' })).text
    ).toMatch('is before since');
    expect(requests.slice(before).filter((r) => r.path === '/v1/transactions')).toEqual([]);
    // a February month ends on its last real day
    await call('list_transactions', { month: '2026-02' });
    expect(lastTxRequest(requests).query.get('until')).toBe('2026-02-28');
  });

  it('9: no budget or space name in tool descriptions or instructions', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const all = [client.getInstructions() ?? '', ...tools.map((t) => JSON.stringify(t))].join('\n');
    expect(all).not.toMatch('My budget');
    expect(all).not.toMatch('Household');
    expect(all).toMatch('the default budget (list_budgets marks it');
  });

  it('9: `budgero mcp --budget X` is resolved to an id once and survives a rename', async () => {
    const api = fake();
    const ctx: McpContext = {
      meta: META,
      client: api.client,
      ensureReady: async () => {},
      version: 'test',
      defaultBudget: 'Vacation',
    };
    const server = buildMcpServer(ctx);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(b);
    const r = await client.callTool({ name: 'list_categories', arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(api.requests.find((x) => x.path === '/v1/categories')!.query.get('budgetId')).toBe('2');
  });

  it('10: unknown ids and failed writes say what happened', async () => {
    const { call } = await connect();
    expect((await call('update_transaction', { id: 9999, amount: 5 })).text).toBe(
      'no transaction 9999'
    );
    expect((await call('update_transaction', { id: 7, memo: 'x' })).text).toBe(
      'Budgero could not apply this change: Account must belong to the transaction budget.'
    );
  });

  it('11: deleting one side of a transfer lists both deleted ids and says so', async () => {
    const { call } = await connect();
    const r = (await call('delete_transaction', { id: 11 })).json;
    expect(r.deleted).toEqual([11, 12]);
    expect(r.note).toMatch('the other side (12) was deleted too');
  });

  it('13: list_transactions returns total, hasMore, limit and offset', async () => {
    const { call } = await connect();
    const r = (await call('list_transactions', { limit: 2 })).json;
    expect(r).toMatchObject({ total: 3, limit: 2, offset: 0, hasMore: true, budget: { id: 1 } });
    expect(r.transactions).toHaveLength(2);
    expect((await call('list_transactions', { limit: 2, offset: 2 })).json.hasMore).toBe(false);
  });

  it('14: add_transaction says Income is for income and refunds, and Transfers is not for transactions', async () => {
    const { client } = await connect();
    const t = (await client.listTools()).tools.find((x) => x.name === 'add_transaction')!;
    expect(t.description).toMatch(/Income category is for income and for refunds/);
    expect(t.description).toMatch(/Transfers category is not for transactions/);
  });

  it('b: account balances as the app shows them; crypto in whole coins', async () => {
    const { call } = await connect();
    const [checking, wallet] = (await call('list_accounts', {})).json;
    expect(checking).toMatchObject({
      balance: 200, // 150 including a −50 payment dated next week
      clearedBalance: 140,
      balanceIncludingFuture: 150,
    });
    expect(wallet).toMatchObject({ currency: 'BTC', balance: 1.5 });
  });
});

describe('spending in Income', () => {
  it('adds a warning to the write result', async () => {
    const { addTransaction } = await import('../src/actions.js');
    const { parseDecimal } = await import('../src/money.js');
    const client = {
      write: async () => ({
        httpStatus: 200,
        answer: { mutationIds: ['hdl_1'], results: [{ id: 24 }] },
      }),
    };
    const lookup = {
      account: async () => ({ ID: 1, Name: 'Cash', Currency: 'USD' }),
      category: async () => ({ id: 9, name: 'Inflow', groupId: 1, group: 'Income' }),
    };
    const out = await addTransaction(
      client as never,
      lookup as never,
      {
        account: 'Cash',
        amount: parseDecimal('1'),
        category: 'Income',
      } as never
    );
    expect(out.warning).toMatch(/Income category/);
    const normal = await addTransaction(
      client as never,
      {
        ...lookup,
        category: async () => ({ id: 3, name: 'Food', groupId: 2, group: 'Everyday' }),
      } as never,
      { account: 'Cash', amount: parseDecimal('1'), category: 'Food' } as never
    );
    expect(normal.warning).toBeUndefined();
  });
});

describe('monthly breakdown with money assigned in later months', () => {
  it('shows the held-back amount and the lines add up to Ready to Assign', async () => {
    const { rtaView } = await import('../src/views.js');
    const v = rtaView(
      {
        month: '2026-08',
        readyToAssign: {
          mode: 'monthly',
          income: 1_000_000,
          assignments: 200_000,
          futureAssignments: 100_000,
          readyToAssign: 700_000,
        },
      } as never,
      'USD'
    );
    expect(v.breakdown).toContainEqual({ label: 'Assigned in future months', amount: -100 });
    expect(v.breakdown.reduce((n, l) => n + l.amount, 0)).toBe(v.readyToAssign);
  });
});
