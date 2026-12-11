import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../src/api.js';
import { startHttp } from '../src/mcp/run.js';
import { buildMcpServer, type McpContext } from '../src/mcp/tools.js';
import type { ProfileMeta } from '../src/profile.js';
import { memIo } from './helpers.js';

const META: ProfileMeta = {
  apiUrl: 'https://my.budgero.app/api/v1',
  spaceId: 's',
  spaceName: 'Household',
  budgetId: 1,
  budgetName: 'Household budget',
  keyName: 'Agent',
  rights: 'write',
  allowDestructive: false,
  connectedAt: '2026-12-07T00:00:00Z',
};

const DATA: Record<string, unknown> = {
  '/v1/budgets': [
    { id: 1, name: 'Household budget', currency: 'EUR', isDefault: true },
    { id: 2, name: 'Vacation', currency: 'USD', isDefault: false },
  ],
  '/v1/accounts': [
    {
      ID: 1,
      Name: 'Checking',
      Currency: 'EUR',
      Type: 'Checking',
      BalanceNative: 1000,
      OnBudget: true,
    },
  ],
  '/v1/category-groups': [{ ID: 11, Name: 'Everyday', Position: 1 }],
  '/v1/categories': [{ ID: 101, Name: 'Groceries', CategoryGroupID: 11, Position: 1 }],
};
/** Budget 2 of the same space. */
const DATA2: Record<string, unknown> = {
  '/v1/accounts': [
    {
      ID: 4,
      Name: 'Travel card',
      Currency: 'USD',
      Type: 'Credit',
      BalanceNative: 0,
      OnBudget: true,
    },
  ],
  '/v1/category-groups': [{ ID: 20, Name: 'Trip', Position: 1 }],
  '/v1/categories': [{ ID: 200, Name: 'Hotels', CategoryGroupID: 20, Position: 1 }],
};

/** A fake worker API: reads from DATA, writes answer 503 pending `pending` times, then 200. */
function fakeApi(pending: number) {
  const writes: {
    method: string;
    url: string;
    budgetId: string | null;
    key: string | null;
    body: string;
  }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const budgetId = u.searchParams.get('budgetId');
    if (method === 'GET')
      return Response.json({
        data: (budgetId === '2' ? DATA2 : DATA)[u.pathname] ?? [],
        stale: false,
      });
    writes.push({
      method,
      url: u.pathname,
      budgetId,
      key: new Headers(init?.headers).get('idempotency-key'),
      body: String(init?.body ?? ''),
    });
    if (pending-- > 0) return Response.json({ error: 'pending' }, { status: 503 });
    return Response.json({ mutationIds: ['hdl_1'], results: [{ id: 42 }] });
  }) as typeof fetch;
  const client = new ApiClient({
    baseUrl: () => 'http://127.0.0.1:1',
    token: 't'.repeat(20),
    fetcher,
    sleep: async () => {},
  });
  return { client, writes };
}

async function connect(ctx: McpContext) {
  const server = buildMcpServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  return client;
}

const ctxFor = (meta: Partial<ProfileMeta>, pending = 0) => {
  const api = fakeApi(pending);
  return {
    api,
    ctx: {
      meta: { ...META, ...meta },
      client: api.client,
      ensureReady: async () => {},
      version: 'test',
    },
  };
};

describe('MCP server', () => {
  it('lists read and write tools; delete only when the key allows it', async () => {
    const names = async (m: Partial<ProfileMeta>) =>
      (await (await connect(ctxFor(m).ctx)).listTools()).tools.map((t) => t.name).sort();
    expect(await names({ rights: 'write' })).toEqual([
      'add_transaction',
      'add_transfer',
      'assign_to_category',
      'find_duplicates',
      'get_budget_month',
      'get_ready_to_assign',
      'list_accounts',
      'list_budgets',
      'list_categories',
      'list_transactions',
      'move_money',
      'update_transaction',
    ]);
    expect(await names({ rights: 'write', allowDestructive: true })).toContain(
      'delete_transaction'
    );
    expect(await names({ rights: 'read' })).toEqual([
      'find_duplicates',
      'get_budget_month',
      'get_ready_to_assign',
      'list_accounts',
      'list_budgets',
      'list_categories',
      'list_transactions',
    ]);
  });

  it('every tool has a description and an object input schema', async () => {
    const { tools } = await (await connect(ctxFor({ allowDestructive: true }).ctx)).listTools();
    for (const t of tools) {
      expect(t.description!.length).toBeGreaterThan(30);
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('add_transaction retries 503 pending with the same Idempotency-Key and body', async () => {
    const { api, ctx } = ctxFor({}, 2);
    const client = await connect(ctx);
    const res = await client.callTool({
      name: 'add_transaction',
      arguments: {
        account: 'Checking',
        amount: 12.5,
        payee: 'Lidl',
        category: 'Groceries',
        date: '2026-12-06',
      },
    });
    expect(res.isError).toBeFalsy();
    const out = JSON.parse((res.content as { text: string }[])[0]!.text);
    expect(out).toMatchObject({ state: 'synced', id: 42 });
    expect(api.writes).toHaveLength(3);
    expect(new Set(api.writes.map((w) => w.key)).size).toBe(1);
    expect(new Set(api.writes.map((w) => w.body)).size).toBe(1);
    expect(JSON.parse(api.writes[0]!.body)).toMatchObject({
      accountId: 1,
      categoryId: 101,
      outflow: 12500,
    });
  });

  it('list_budgets, and a budget argument that works in another budget of the space', async () => {
    const { api, ctx } = ctxFor({});
    const client = await connect(ctx);
    const list = await client.callTool({ name: 'list_budgets', arguments: {} });
    expect(JSON.parse((list.content as { text: string }[])[0]!.text)).toEqual([
      { id: 1, name: 'Household budget', currency: 'EUR', isDefault: true },
      { id: 2, name: 'Vacation', currency: 'USD', isDefault: false },
    ]);
    const res = await client.callTool({
      name: 'add_transaction',
      arguments: {
        budget: 'Vacation',
        account: 'Travel card',
        amount: 80,
        category: 'Hotels',
        date: '2026-12-06',
      },
    });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toMatchObject({
      budget: { id: 2, name: 'Vacation' },
    });
    expect(api.writes[0]).toMatchObject({ url: '/v1/transactions', budgetId: '2' });
    expect(JSON.parse(api.writes[0]!.body)).toMatchObject({
      accountId: 4,
      categoryId: 200,
      outflow: 80000,
    });
    // no budget argument: the default budget, sent explicitly
    await client.callTool({
      name: 'add_transaction',
      arguments: { account: 'Checking', amount: 1 },
    });
    expect(api.writes[1]).toMatchObject({ budgetId: '1' });
    const bad = await client.callTool({ name: 'list_accounts', arguments: { budget: 'Nope' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as { text: string }[])[0]!.text).toMatch(/no budget named "Nope"/);
    const tools = (await client.listTools()).tools;
    for (const t of tools.filter((x) => x.name !== 'list_budgets'))
      expect(Object.keys(t.inputSchema.properties ?? {})).toContain('budget');
  });

  it('two calls use two keys', async () => {
    const { api, ctx } = ctxFor({});
    const client = await connect(ctx);
    for (let i = 0; i < 2; i++)
      await client.callTool({
        name: 'move_money',
        arguments: { from: 'rta', to: 101, amount: '5', month: '2026-12' },
      });
    expect(api.writes[0]!.key).not.toBe(api.writes[1]!.key);
    expect(JSON.parse(api.writes[0]!.body)).toEqual({ from: 'rta', to: 101, amount: 5000 });
  });

  it('a bad name comes back as a tool error, not a crash', async () => {
    const client = await connect(ctxFor({}).ctx);
    const res = await client.callTool({
      name: 'add_transaction',
      arguments: { account: 'Nope', amount: 1 },
    });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0]!.text).toMatch(/no account named "Nope"/);
  });

  it('HTTP mode needs the bearer token', async () => {
    const { ctx } = ctxFor({ rights: 'read' });
    const http = await startHttp(ctx, 0, 'x'.repeat(40));
    const addr = http.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/mcp`;
    const init = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    };
    try {
      expect((await fetch(url, init)).status).toBe(401);
      const ok = await fetch(url, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${'x'.repeat(40)}` },
      });
      expect(ok.status).toBe(200);
      expect(await ok.text()).toContain('list_accounts');
      const evil = await fetch(url, {
        ...init,
        headers: {
          ...init.headers,
          origin: 'https://evil.example',
          authorization: `Bearer ${'x'.repeat(40)}`,
        },
      });
      expect(evil.status).toBe(403);
    } finally {
      await new Promise((r) => http.close(r));
    }
  });
});

describe('budgero mcp started by hand', () => {
  it('prints setup help in a terminal instead of waiting for JSON-RPC', async () => {
    const { cmdMcp } = await import('../src/commands.js');
    const io = memIo();
    io.isTTY = true;
    const open = vi.fn();
    await cmdMcp({ io, profile: 'default', json: false, verbose: false, open }, []);
    expect(open).not.toHaveBeenCalled();
    expect(io.stdout).toEqual([]);
    const text = io.stderr.join('\n');
    expect(text).toContain('"command": "npx"');
    expect(text).toContain('claude mcp add budgero -- npx -y budgero@latest mcp');
    expect(text).toContain('"budgero@latest"');
    expect(text).not.toMatch(/"budgero",|-y budgero mcp/);
    expect(text).toContain('codex mcp add budgero');
  });
});

describe('MCP result shapes', () => {
  it('a transfer write reports both new transaction ids', async () => {
    const { addTransfer } = await import('../src/actions.js');
    const fake = {
      write: async () => ({
        httpStatus: 200,
        answer: { mutationIds: ['hdl_1'], results: [{ sourceId: 11, destinationId: 12 }] },
      }),
    };
    const accounts: Record<number, { ID: number; Name: string; Currency: string }> = {
      1: { ID: 1, Name: 'Checking', Currency: 'EUR' },
      2: { ID: 2, Name: 'Cash', Currency: 'EUR' },
    };
    const lookup = { account: async (r: number) => accounts[r] };
    const r = await addTransfer(fake as never, lookup as never, {
      from: 1,
      to: 2,
      amount: { whole: '5', frac: '' },
    });
    expect(r.transfer).toEqual({ sourceId: 11, destinationId: 12 });
  });

  it('a transfer row without a payee shows the other account', async () => {
    const { txView } = await import('../src/views.js');
    const v = txView({
      ID: 11,
      Date: '2026-12-07',
      Payee: '',
      TransferAccountName: 'Cash',
    } as never);
    expect(v.payee).toBe('Transfer: Cash');
    expect(txView({ ID: 12, Date: '2026-12-07', Payee: '' } as never).payee).toBeNull();
  });
});
