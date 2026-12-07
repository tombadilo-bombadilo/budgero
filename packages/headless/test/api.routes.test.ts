import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createHeadlessDatabase } from '../src/platform/database.js';
import type { HeadlessState } from '../src/state.js';
import { matchToken } from '../src/api/server.js';
import {
  ADMIN,
  apiFixture,
  CONFIG,
  entry,
  READ,
  record,
  TOKENS,
  WRITE,
  type Fixture,
} from './api-fixture.js';

/** A port free right now (a fixed, non-zero port for startApi). */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '::', () => {
      const { port } = srv.address() as AddressInfo;
      srv.close(() => resolve(port));
    });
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

// one row per route
// routed writes: api.writes and wrappers tests
const TABLE: [string, string, string | undefined, number[]][] = [
  ['GET', '/healthz', undefined, [200, 200, 200, 200, 503, 503, 503]],
  ['GET', '/v1/status', READ, [200, 200, 200, 200, 200, 200, 200]],
  ['GET', '/v1/mutations/hdl_x', READ, [404, 200, 200, 200, 200, 200, 200]],
  ['GET', '/v1/accounts', READ, [503, 503, 503, 200, 503, 503, 503]],
  ['POST', '/v1/unrouted', WRITE, [404, 404, 404, 404, 404, 404, 404]],
  ['POST', '/v1/admin/quarantine/k1/ack', ADMIN, [404, 200, 200, 200, 200, 200, 503]],
  ['POST', '/v1/admin/quarantine/k1/retry', ADMIN, [404, 409, 409, 200, 409, 409, 503]],
  ['POST', '/v1/admin/outbox/hdl_x/drop', ADMIN, [404, 409, 409, 409, 200, 409, 503]],
  ['GET', '/v1/debug/db', ADMIN, [404, 404, 404, 404, 404, 404, 503]],
];
const CASES = TABLE.flatMap(([method, path, token, codes]) =>
  STATES.map((state, i) => [method, path, state, codes[i]!, token] as const)
);

let db: unknown;
let f: Fixture | undefined;
let out: ReturnType<typeof vi.spyOn>;
beforeAll(async () => {
  db = await createHeadlessDatabase();
});
beforeEach(() => {
  out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(async () => {
  await f?.close();
  f = undefined;
  vi.restoreAllMocks();
});
afterAll(() => {
  db = undefined;
});

const seeded = (state: HeadlessState, readsOpen = false) =>
  apiFixture({
    state,
    db,
    readsOpen,
    over: { config: { ...CONFIG, readOnly: false } },
    seed: async ({ ledger, quarantine, outbox }) => {
      await outbox.save('space', [entry('hdl_x')]);
      await ledger.upsert(record('key-1', [{ opId: 'hdl_x', state: 'nacked' }]));
      await quarantine.upsert({
        key: 'k1',
        version: 7,
        op: 'transactions.add',
        error: { name: 'E', message: 'm' },
        at: 'now',
      });
    },
  });

describe('route × state table', () => {
  it.each(CASES)('%s %s in %s ⇒ %i', async (method, path, state, code, token) => {
    f = await seeded(state);
    const res = await f.req(method, path, token);
    expect(res.status).toBe(code);
    expect(res.headers.get('content-type')).toBe('application/json');
    await res.json();
  });

  it('listens on IPv6 loopback too: some container networks resolve localhost to ::1 first', async () => {
    f = await apiFixture({ state: 'live', over: { port: await freePort() } });
    const r = await fetch(`http://[::1]:${f.port}/healthz`);
    expect(r.status).toBe(200);
    expect(existsSync(join(f.ctx.dir, 'api-port'))).toBe(false); // a fixed port writes no api-port
  });

  it('port 0 binds 127.0.0.1 only and writes api-port (0600)', async () => {
    f = await apiFixture({ state: 'live' });
    expect((await fetch(`http://127.0.0.1:${f.port}/healthz`)).status).toBe(200);
    await expect(fetch(`http://[::1]:${f.port}/healthz`)).rejects.toThrow();
    expect(readFileSync(join(f.ctx.dir, 'api-port'), 'utf8')).toBe(`${f.port}\n`);
    expect(statSync(join(f.ctx.dir, 'api-port')).mode & 0o777).toBe(0o600);
  });

  it('/v1/status outbox and nack fields: defaults, then the live values', async () => {
    f = await seeded('live');
    const body = (await (await f.req('GET', '/v1/status', READ)).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ outbox_size: 1, outbox_divergent: false, last_nack: null });
    expect(body.quarantined).toEqual([
      {
        key: 'k1',
        version: 7,
        op: 'transactions.add',
        error: { name: 'E', message: 'm' },
        acked: false,
        covered: false,
        tainted: false,
      },
    ]);
    await f.close();
    const nacks = {
      last: { id: 'hdl_x', code: 'invalid', at: '2026-11-26T10:00:00.000Z' },
      divergent: true,
    };
    f = await apiFixture({ state: 'outbox_blocked', db, over: { nacks } });
    expect(await (await f.req('GET', '/v1/status', ADMIN)).json()).toMatchObject({
      state: 'outbox_blocked',
      outbox_size: 0,
      last_nack: nacks.last,
      outbox_divergent: true,
    });
  });

  it('/v1/status last_exit comes from the previous exit-info', async () => {
    f = await seeded('live');
    expect((await (await f.req('GET', '/v1/status', READ)).json()).last_exit).toBeNull();
    f.ctx.info.lastExit = {
      code: 78,
      reason: 'retry_bootstrap',
      at: '2026-12-01T00:00:00.000Z',
      uptime_s: 3,
    };
    expect((await (await f.req('GET', '/v1/status', READ)).json()).last_exit).toEqual({
      code: 78,
      reason: 'retry_bootstrap',
      at: '2026-12-01T00:00:00.000Z',
    });
  });

  it('reads in bootstrapping after the activation report ⇒ 200 + stale: true', async () => {
    f = await seeded('bootstrapping', true);
    const res = await f.req('GET', '/v1/accounts', READ);
    expect(res.status).toBe(200);
    expect((await res.json()).stale).toBe(true);
  });

  it('reads in live are not stale', async () => {
    f = await seeded('live');
    expect((await (await f.req('GET', '/v1/accounts', READ)).json()).stale).toBe(false);
  });

  it('a write method on a /v1/ path with no route ⇒ 404, whatever the token', async () => {
    f = await seeded('live');
    for (const [m, p] of [
      ['PATCH', '/v1/accounts/1'],
      ['DELETE', '/v1/categories/1'],
      ['PUT', '/v1/transactions/1'],
      ['POST', '/v1/admin/queue/x/drop'],
    ])
      for (const t of [undefined, WRITE, ADMIN])
        expect((await f.req(m!, p!, t)).status, `${m} ${p}`).toBe(404);
  });

  it('GET /v1/mutations/{id}: public state, unknown id ⇒ 404', async () => {
    f = await apiFixture({
      state: 'live',
      seed: ({ ledger }) =>
        ledger.upsert(
          record('key-1', [
            { opId: 'hdl_q', state: 'queued' },
            { opId: 'hdl_a', state: 'acked', version: 9 },
          ])
        ),
    });
    const get = async (id: string) => (await f!.req('GET', `/v1/mutations/${id}`, READ)).json();
    expect(await get('hdl_q')).toEqual({
      id: 'hdl_q',
      state: 'pending',
      version: null,
      reordered: false,
    });
    expect(await get('hdl_a')).toEqual({
      id: 'hdl_a',
      state: 'acked',
      version: 9,
      reordered: false,
    });
    expect((await f.req('GET', '/v1/mutations/hdl_nope', READ)).status).toBe(404);
  });

  it('GET /v1/ops lists the tiers and allowDestructive', async () => {
    f = await seeded('live');
    const { data } = await (await f.req('GET', '/v1/ops', READ)).json();
    expect(data.allowed).toContain('transactions.add');
    expect(data.destructive).toContain('budgets.delete');
    expect(data.closedPrefixes).toContain('history.');
    expect(data.allowDestructive).toBe(false);
  });

  it('/v1/debug/db with --bench returns the DB bytes', async () => {
    f = await apiFixture({ state: 'live', db, over: { bench: true } });
    const res = await f.req('GET', '/v1/debug/db', ADMIN);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it('healthz body is {state, reason}', async () => {
    f = await seeded('halted');
    f.ctx.sm.reason = 'auth_failed';
    expect(await (await f.req('GET', '/healthz')).json()).toEqual({
      state: 'halted',
      reason: 'auth_failed',
    });
  });

  it('unknown route or method ⇒ 404 not_found', async () => {
    f = await seeded('live');
    for (const [m, p] of [
      ['GET', '/v1/nope'],
      ['POST', '/v1/unrouted'],
      ['POST', '/v1/status'],
    ]) {
      const res = await f.req(m!, p!, ADMIN);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found' });
    }
  });
});

describe('auth', () => {
  it('missing bearer ⇒ 401', async () => {
    f = await seeded('live');
    for (const p of ['/v1/status', '/v1/accounts']) {
      const res = await f.req('GET', p);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
    }
    expect((await f.req('POST', '/v1/admin/quarantine/k1/ack')).status).toBe(401);
  });

  it('read or write token on an admin route ⇒ 403 role', async () => {
    f = await seeded('live');
    for (const t of [READ, WRITE]) {
      const res = await f.req('POST', '/v1/admin/quarantine/k1/ack', t);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'role' });
    }
    expect((await f.req('GET', '/v1/debug/db', READ)).status).toBe(403);
  });

  it('unknown or prefix token ⇒ 401', async () => {
    f = await seeded('live');
    expect((await f.req('GET', '/v1/status', 'nope')).status).toBe(401);
    expect((await f.req('GET', '/v1/status', READ.slice(0, -1))).status).toBe(401);
    expect((await f.req('GET', '/v1/status', `${READ}x`)).status).toBe(401);
  });

  it('every role reads /v1/status', async () => {
    f = await seeded('live');
    for (const t of [READ, WRITE, ADMIN])
      expect((await f.req('GET', '/v1/status', t)).status).toBe(200);
  });

  it('/v1/status needs a bearer once configured, not in not_configured', async () => {
    f = await seeded('live');
    expect((await f.req('GET', '/v1/status')).status).toBe(401);
    await f.close();
    f = await apiFixture({ state: 'not_configured' });
    expect((await f.req('GET', '/v1/status')).status).toBe(200);
  });

  it('a token is never echoed in a body nor written to the log', async () => {
    f = await seeded('live');
    const bodies: string[] = [];
    for (const t of [...TOKENS.map((x) => x.token), 'wrong-token-0123456789']) {
      for (const [m, p] of [
        ['GET', '/v1/status'],
        ['GET', '/v1/nope'],
      ]) {
        bodies.push(await (await f.req(m!, p!, t)).text());
      }
    }
    const logged = out.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
    for (const t of TOKENS) {
      expect(bodies.join('\n')).not.toContain(t.token);
      expect(logged).not.toContain(t.token);
    }
    expect(logged).not.toContain('wrong-token');
  });

  it('matchToken: exact match only, first configured token wins', () => {
    expect(matchToken(`Bearer ${ADMIN}`, TOKENS)?.role).toBe('admin');
    expect(matchToken(`bearer ${ADMIN}`, TOKENS)?.role).toBe('admin'); // scheme is case-insensitive
    expect(matchToken(`BEARER ${READ}`, TOKENS)?.role).toBe('read');
    expect(matchToken(`Basic ${ADMIN}`, TOKENS)).toBeUndefined();
    expect(matchToken(`Bearer ${ADMIN} x`, TOKENS)).toBeUndefined();
    expect(matchToken(undefined, TOKENS)).toBeUndefined();
    expect(matchToken('Bearer ', TOKENS)).toBeUndefined();
  });
});

describe('server lifecycle', () => {
  it('listens until close() and logs the port once', async () => {
    f = await apiFixture({ state: 'not_configured' });
    expect((await f.req('GET', '/healthz')).status).toBe(200);
    const lines = out.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((l: string) => l.includes('api listening'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).port).toBeGreaterThan(0);
  });
});
