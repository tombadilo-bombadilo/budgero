// Search, amount and status filters and find_duplicates: what the MCP tools and the CLI send to the worker.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { ApiClient } from '../src/api.js';
import { run } from '../src/main.js';
import { buildMcpServer, type McpContext } from '../src/mcp/tools.js';
import type { ProfileMeta } from '../src/profile.js';
import { amountQuery } from '../src/search.js';
import type { Session } from '../src/session.js';
import { parseDecimal } from '../src/money.js';
import { memIo } from './helpers.js';

const META: ProfileMeta = {
  apiUrl: 'https://my.budgero.app/api/v1',
  spaceId: 's',
  spaceName: 'Household',
  budgetId: 1,
  budgetName: 'Home',
  keyName: 'Agent',
  rights: 'read',
  allowDestructive: false,
  connectedAt: '2026-12-07T00:00:00Z',
};

const TX = (id: number, account: number, out: number, date = '2026-12-01') => ({
  ID: id,
  Date: date,
  CategoryID: 101,
  Category: 'Groceries',
  Memo: 'INV-7781',
  Payee: 'Lidl',
  Reconciled: false,
  Cleared: false,
  InflowConverted: 0,
  OutflowConverted: out,
  InflowNative: 0,
  OutflowNative: out,
  AccountID: account,
  Account: account === 1 ? 'Checking' : account === 2 ? 'Wallet' : 'Yen',
});

const READS: Record<string, unknown> = {
  '/v1/budgets': [{ id: 1, name: 'Home', currency: 'USD', isDefault: true }],
  '/v1/accounts': [
    {
      ID: 1,
      Name: 'Checking',
      Currency: 'USD',
      Type: 'Checking',
      BalanceNative: 0,
      OnBudget: true,
    },
    { ID: 2, Name: 'Wallet', Currency: 'BTC', Type: 'Cash', BalanceNative: 0, OnBudget: false },
    { ID: 3, Name: 'Yen', Currency: 'JPY', Type: 'Cash', BalanceNative: 0, OnBudget: true },
  ],
  '/v1/category-groups': [{ ID: 11, Name: 'Everyday', Position: 1 }],
  '/v1/categories': [{ ID: 101, Name: 'Groceries', CategoryGroupID: 11, Position: 1 }],
};

function fake() {
  const requests: { path: string; query: URLSearchParams }[] = [];
  const fetcher = (async (url: string) => {
    const u = new URL(url);
    requests.push({ path: u.pathname, query: u.searchParams });
    const limit = Number(u.searchParams.get('limit') ?? 100);
    const offset = Number(u.searchParams.get('offset') ?? 0);
    if (u.pathname === '/v1/transactions')
      return Response.json({
        data: [TX(1, 1, 12_500), TX(2, 2, 150_000)],
        stale: false,
        page: { total: 2, limit, offset, hasMore: false },
      });
    if (u.pathname === '/v1/transactions/duplicates')
      return Response.json({
        data: [
          {
            accountId: 2,
            account: 'Wallet',
            amount: -150_000,
            transactions: [TX(5, 2, 150_000, '2026-11-30'), TX(6, 2, 150_000)],
          },
          {
            accountId: 1,
            account: 'Checking',
            amount: -12_500,
            transactions: [TX(3, 1, 12_500, '2026-11-29'), TX(4, 1, 12_500, '2026-11-30')],
          },
        ],
        stale: false,
        page: { total: 2, limit, offset, hasMore: false },
      });
    return Response.json({ data: READS[u.pathname] ?? [], stale: false });
  }) as typeof fetch;
  const client = new ApiClient({
    baseUrl: () => 'http://127.0.0.1:1',
    token: 't'.repeat(20),
    fetcher,
    sleep: async () => {},
  });
  return { client, requests };
}

const lastTo = (rs: { path: string; query: URLSearchParams }[], path: string) =>
  Object.fromEntries(rs.filter((r) => r.path === path).at(-1)!.query);

async function mcp() {
  const api = fake();
  const ctx: McpContext = {
    meta: META,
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
  return { client, call, requests: api.requests };
}

describe('amount filters: decimal → worker query', () => {
  const d = (v: string) => parseDecimal(v, { allowZero: true });
  it('with an account: that account currency units, precision checked', () => {
    expect(amountQuery({ amount: d('12.5') }, 'USD', true)).toEqual({ amount: '12500' });
    expect(amountQuery({ min: d('0.0015'), max: d('1') }, 'BTC', true)).toEqual({
      minAmount: '150000',
      maxAmount: '100000000',
    });
    expect(amountQuery({ amount: d('1500') }, 'JPY', true)).toEqual({ amount: '1500000' });
    expect(() => amountQuery({ amount: d('1.005') }, 'USD', true)).toThrow(/at most 2 decimals/);
    expect(() => amountQuery({ amount: d('1.5') }, 'JPY', true)).toThrow(/whole numbers/);
  });

  it('without an account: decimals, read by the worker in each row currency', () => {
    expect(amountQuery({ amount: d('12.5') }, undefined, false)).toEqual({
      amountFormat: 'decimal',
      amount: '12.5',
    });
    expect(amountQuery({ min: d('0.00000001') }, undefined, false)).toEqual({
      amountFormat: 'decimal',
      minAmount: '0.00000001',
    });
    expect(amountQuery({}, undefined, false)).toEqual({});
    expect(() => amountQuery({ min: d('5'), max: d('4.99') }, undefined, false)).toThrow(
      /more than the maximum/
    );
  });
});

describe('MCP list_transactions search and filters', () => {
  it('the schema offers query, amounts, direction and status, described for agents', async () => {
    const { client } = await mcp();
    const { tools } = await client.listTools();
    const lt = tools.find((t) => t.name === 'list_transactions')!;
    const props = lt.inputSchema.properties as Record<
      string,
      { description?: string; enum?: string[] }
    >;
    for (const k of ['query', 'amount', 'minAmount', 'maxAmount', 'direction', 'status'])
      expect(props[k], k).toBeDefined();
    expect(props.query!.description).toMatch(/bank reference|transaction id/);
    expect(props.query!.description).toMatch(/memo/);
    expect(props.status!.enum).toEqual(['uncleared', 'cleared', 'reconciled']);
    const fd = tools.find((t) => t.name === 'find_duplicates')!;
    expect(fd.annotations?.readOnlyHint).toBe(true);
    expect(Object.keys(fd.inputSchema.properties as object).sort()).toEqual(
      ['account', 'budget', 'days', 'limit', 'month', 'offset', 'since', 'until'].sort()
    );
  });

  it('with an account: amounts in its units; query, status and direction pass through', async () => {
    const { call, requests } = await mcp();
    const r = await call('list_transactions', {
      account: 'Wallet',
      query: '  INV-7781 ',
      amount: 0.0015,
      direction: 'outflow',
      status: 'uncleared',
    });
    expect(r.isError).toBe(false);
    expect(lastTo(requests, '/v1/transactions')).toMatchObject({
      account: '2',
      query: 'INV-7781',
      amount: '150000',
      direction: 'outflow',
      status: 'uncleared',
    });
    expect(lastTo(requests, '/v1/transactions').amountFormat).toBeUndefined();
    // rows come back as decimals in their own account currency
    expect(r.json.transactions.map((t: { amount: number }) => t.amount)).toEqual([-12.5, -0.0015]);
  });

  it('without an account, across currencies: decimals for the worker to read per row', async () => {
    const { call, requests } = await mcp();
    await call('list_transactions', { minAmount: '10', maxAmount: 12.5 });
    expect(lastTo(requests, '/v1/transactions')).toMatchObject({
      amountFormat: 'decimal',
      minAmount: '10',
      maxAmount: '12.5',
    });
  });

  it('refuses bad filters before asking the worker', async () => {
    const { call, requests } = await mcp();
    const before = requests.filter((r) => r.path === '/v1/transactions').length;
    expect((await call('list_transactions', { account: 'Checking', amount: 1.005 })).text).toMatch(
      /USD amounts have at most 2 decimals/
    );
    expect((await call('list_transactions', { minAmount: 5, maxAmount: 4 })).text).toMatch(
      /more than the maximum/
    );
    expect((await call('list_transactions', { status: 'pending' })).isError).toBe(true);
    expect((await call('list_transactions', { query: 'x'.repeat(201) })).isError).toBe(true);
    expect(requests.filter((r) => r.path === '/v1/transactions').length).toBe(before);
  });
});

describe('MCP find_duplicates', () => {
  it('sends days (default 3) and returns groups in each account currency', async () => {
    const { call, requests } = await mcp();
    const r = await call('find_duplicates', {});
    expect(lastTo(requests, '/v1/transactions/duplicates')).toMatchObject({
      days: '3',
      limit: '100',
      offset: '0',
    });
    expect(r.json).toMatchObject({ days: 3, total: 2, hasMore: false });
    expect(r.json.groups[0]).toMatchObject({ account: 'Wallet', amount: -0.0015 });
    expect(r.json.groups[1]).toMatchObject({ account: 'Checking', amount: -12.5 });
    expect(r.json.groups[1].transactions.map((t: { id: number }) => t.id)).toEqual([3, 4]);
  });

  it('account, month and days narrow it; days over 14 is refused', async () => {
    const { call, requests } = await mcp();
    await call('find_duplicates', { account: 'Checking', month: '2026-02', days: 7 });
    expect(lastTo(requests, '/v1/transactions/duplicates')).toMatchObject({
      account: '1',
      since: '2026-02-01',
      until: '2026-02-28',
      days: '7',
    });
    expect((await call('find_duplicates', { days: 15 })).isError).toBe(true);
  });
});

describe('CLI tx list / tx duplicates', () => {
  const session = () => {
    const api = fake();
    const s: Session = {
      name: 'default',
      dir: '/nonexistent',
      meta: META,
      client: api.client,
      close: async () => {},
    };
    return { open: async () => s, requests: api.requests };
  };

  it('parses -q, --amount, --min/--max, --outflow, --status', async () => {
    const { open, requests } = session();
    const io = memIo();
    const code = await run(
      [
        'tx',
        'list',
        '-q',
        'INV 7781',
        '--min',
        '10',
        '--max',
        '20',
        '--outflow',
        '--status',
        'cleared',
      ],
      io,
      { open }
    );
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(lastTo(requests, '/v1/transactions')).toMatchObject({
      query: 'INV 7781',
      amountFormat: 'decimal',
      minAmount: '10',
      maxAmount: '20',
      direction: 'outflow',
      status: 'cleared',
    });
    await run(['tx', 'list', '--amount', '1500', '--account', 'Yen', '--inflow'], memIo(), {
      open,
    });
    expect(lastTo(requests, '/v1/transactions')).toMatchObject({
      account: '3',
      amount: '1500000',
      direction: 'inflow',
    });
  });

  it.each([
    [['tx', 'list', '--inflow', '--outflow'], /exclude each other/],
    [['tx', 'list', '--status', 'pending'], /invalid status/],
    [['tx', 'list', '--amount', '-5'], /invalid amount|argument is ambiguous/i],
    [['tx', 'list', '--min', '9', '--max', '3'], /more than the maximum/],
    [['tx', 'list', '-q', 'x'.repeat(201)], /longer than 200/],
    [['tx', 'duplicates', '--days', '15'], /days must be/],
    [['tx', 'duplicates', '--days', 'x'], /days must be/],
  ])('%j is a usage error', async (argv, msg) => {
    const { open } = session();
    const io = memIo();
    expect(await run(argv, io, { open })).toBe(2);
    expect(io.stderr.join('\n')).toMatch(msg);
  });

  it('tx duplicates prints the groups and says nothing changed', async () => {
    const { open, requests } = session();
    const io = memIo();
    expect(
      await run(['tx', 'duplicates', '--days', '5', '--account', 'Checking'], io, { open })
    ).toBe(0);
    expect(lastTo(requests, '/v1/transactions/duplicates')).toMatchObject({
      days: '5',
      account: '1',
    });
    const out = io.stdout.join('\n');
    expect(out).toContain('Wallet: -0.0015 × 2');
    expect(out).toContain('Checking: -12.50 × 2');
    expect(out).toMatch(/2 groups of possible duplicates .*within 5 days.*Nothing was changed/);
    const json = memIo();
    await run(['tx', 'duplicates', '--json'], json, { open });
    expect(JSON.parse(json.stdout[0]!)[0]).toMatchObject({ account: 'Wallet', amount: -0.0015 });
  });

  it('help lists the new flags and the currency decimals', async () => {
    const io = memIo();
    await run(['--help'], io);
    const help = io.stdout.join('\n');
    expect(help).toContain('tx duplicates');
    expect(help).toMatch(
      /-q TEXT\] \[--amount X \| --min X --max X\] \[--inflow\|--outflow\] \[--status S\]/
    );
    expect(help).toContain('8 for crypto');
    expect(help).not.toContain('at most 3 decimals');
  });
});
