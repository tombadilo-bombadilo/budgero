import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MutationPayload, WsMessage } from '@budgero/runtime';
import { main, type MainDeps, type MainHandle } from '../src/main.js';
import { parseArgs } from '../src/startup.js';
import { readExitInfo } from '../src/exit-info.js';
import { installLocalStorageShim } from '../src/platform/storage.js';
import { resetLoaderError } from '../src/platform/database.js';
import { AuthFailure, BadResponse, ServerFailure, TransportFailure } from '../src/platform/http.js';
import type { WebSocketShimOptions } from '../src/platform/websocket.js';
import {
  buildCoordinator as realBuildCoordinator,
  type CoordinatorCtx,
} from '../src/runtime/coordinator.js';
import { crashAt } from '../src/crash-points.js';
import { startApi } from '../src/api/server.js';
import type { StateMachine } from '../src/state.js';

class FakeWebSocket {
  static OPEN = 1;

  static CONNECTING = 0;

  static CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;

  onopen: (() => void) | null = null;

  onclose: (() => void) | null = null;

  onerror: (() => void) | null = null;

  onmessage: ((e: { data: string }) => void) | null = null;

  send(): void {}

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

const SPACE = 's1';
const GOOD = { url: 'http://budgero.test', user: 'u', spaceId: SPACE, budgetId: 1 };
const WRITABLE = { ...GOOD, readOnly: false };
const m = (id: string): MutationPayload => ({
  id,
  baseVersion: 1,
  v: 2,
  op: 'noop',
  args: {},
  timestamp: new Date('2026-11-01T00:00:00Z'),
  spaceId: SPACE,
});
const record = (ops: { opId: string; state: string }[]) => ({
  key: 'k',
  bodyHash: 'h',
  nonce: 'n',
  base: 1,
  reordered: false,
  partial: false,
  generated: {},
  ops: ops.map((o) => ({ ...o, entry: m(o.opId) })),
});

let dir: string;
let calls: string[];
let ws: WebSocketShimOptions;
let exitCodes: number[];
let handles: MainHandle[];
let built: { coordinator: { destroy?(): void } } | undefined;
let diag: { blobVersion?: number; initialCatchUpSettled: boolean };
let budgetsInDb: number[] = [1];
let origFetch: typeof fetch;

beforeEach(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
  for (const k of ['log', 'warn', 'info', 'debug', 'error'] as const)
    vi.spyOn(console, k).mockImplementation(() => {});
  vi.stubGlobal('WebSocket', FakeWebSocket);
  installLocalStorageShim();
  resetLoaderError();
  origFetch = globalThis.fetch;
  dir = await mkdtemp(join(tmpdir(), 'bh-main-'));
  calls = [];
  exitCodes = [];
  handles = [];
  built = undefined;
  fake = undefined;
  diag = { blobVersion: 5, initialCatchUpSettled: true };
});
afterEach(async () => {
  for (const h of handles) await h.stop();
  (built?.coordinator as { destroy?(): void } | undefined)?.destroy?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  globalThis.fetch = origFetch;
  await rm(dir, { recursive: true, force: true });
});

async function secret(name: string, content: string) {
  await writeFile(join(dir, name), content, { mode: 0o600 });
  await chmod(join(dir, name), 0o600);
}
async function configure(cfg: object = GOOD, files: Record<string, unknown> = {}) {
  await writeFile(join(dir, 'config.json'), JSON.stringify(cfg));
  await secret('password', 'pw');
  await secret('space.key', Buffer.alloc(32, 7).toString('base64'));
  await secret('tokens', `alice:admin:${'a'.repeat(20)}\n`);
  for (const [name, v] of Object.entries(files))
    await writeFile(join(dir, name), typeof v === 'string' ? v : JSON.stringify(v));
}

function fakeHttp(over: Record<string, unknown> = {}) {
  return {
    versionLatest: vi.fn(async () => {
      calls.push('version');
      return { build_version: 'dev' };
    }),
    login: vi.fn(async () => {
      calls.push('login');
      return { token: 'tok', expiresAt: Date.now() + 3_600_000 };
    }),
    getDatabaseState: vi.fn(async () => ({ version: 1, mutation_version: 0 })),
    downloadBlob: vi.fn(async () => null),
    listSpaces: vi.fn(async () => [
      {
        space_id: SPACE,
        display_name: 'S',
        owner_user_id: 'u1',
        role: 'owner',
        invitation_status: 'accepted',
        encrypted_space_key: '',
        created_at: '2024-01-01',
      },
    ]),
    getProfile: vi.fn(async () => ({ primary_space_id: SPACE })),
    checkApiHealth: vi.fn(async () => true),
    lastBlobBound: () => ({ present: false }),
    lastDatabaseState: () => ({ mutation_version: 0 }),
    ...over,
  };
}

type Fake = ReturnType<typeof fakeBuilt>;
function fakeBuilt(ctx: CoordinatorCtx, activate?: (ctx: CoordinatorCtx) => Promise<void>) {
  const sm: StateMachine = ctx.sm;
  return {
    ctx,
    coordinator: {
      halt: vi.fn((r: string) => calls.push(`halt:${r}`)),
      getSyncDiagnostics: () => diag,
      onSyncStatus: () => () => {},
    },
    activate: vi.fn(async () => {
      calls.push('activate');
      await activate?.(ctx);
    }),
    budgetIds: vi.fn(() => budgetsInDb),
    rules: { onSocketOpenOrClose: vi.fn(() => calls.push('rules')) },
    haltWith: vi.fn(async (r: string) => {
      sm.halt(r as never);
      calls.push(`haltWith:${r}`);
    }),
    exit: vi.fn((code: number, reason: string) => {
      if (sm.scheduleExit(code as never, reason)) calls.push(`exit:${code}:${reason}`);
    }),
  };
}

let fake: Fake | undefined;
async function start(
  extra: string[] = [],
  over: Partial<MainDeps> = {},
  http = fakeHttp(),
  activate?: (ctx: CoordinatorCtx) => Promise<void>
) {
  const h = await main(['--config-dir', dir, ...extra], {
    http: () => http as never,
    installWebSocketShim: (o) => {
      ws = o;
    },
    buildCoordinator: ((ctx: CoordinatorCtx) => (fake = fakeBuilt(ctx, activate))) as never,
    exit: ((code: number) => {
      exitCodes.push(code);
    }) as never,
    startApi: async () => ({ close: async () => {} }),
    ...over,
  });
  handles.push(h);
  return { h, http };
}
const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

describe('config dir', () => {
  it('defaults to /data', () => {
    expect(parseArgs([], {}).dir).toBe('/data');
  });
  it('HEADLESS_CONFIG_DIR overrides the default', () => {
    expect(parseArgs([], { HEADLESS_CONFIG_DIR: '/x' }).dir).toBe('/x');
  });
  it('--config-dir wins over HEADLESS_CONFIG_DIR', () => {
    expect(parseArgs(['--config-dir', '/y'], { HEADLESS_CONFIG_DIR: '/x' }).dir).toBe('/y');
    expect(parseArgs(['--config-dir=/y'], { HEADLESS_CONFIG_DIR: '/x' }).dir).toBe('/y');
  });
  it('--config-dir with no value ⇒ config:argv', () => {
    expect(parseArgs(['--config-dir'], {}).error).toBe('config:argv');
    expect(parseArgs(['--config-dir='], {}).error).toBe('config:argv');
  });
  it('--config-dir followed by another flag ⇒ config:argv', () => {
    expect(parseArgs(['--config-dir', '--bench'], {}).error).toBe('config:argv');
  });
  it('--backoff-ms is an unknown flag ⇒ config:argv', () => {
    expect(parseArgs(['--backoff-ms', '5'], {}).error).toBe('config:argv');
  });
  it('config.json with a non-boolean readOnly ⇒ exit 1 config:readOnly', async () => {
    await configure({ ...GOOD, readOnly: 'yes' });
    const { h } = await start();
    await h.ready;
    expect(exitCodes).toEqual([1]);
    expect(readExitInfo(dir)?.reason).toBe('config:readOnly');
  });
});

describe('startup order', () => {
  it('order of calls is version → login → activate; live once catch-up settled', async () => {
    await configure();
    const { h } = await start();
    await h.ready;
    expect(calls.filter((c) => ['version', 'login', 'activate'].includes(c))).toEqual([
      'version',
      'login',
      'activate',
    ]);
    await vi.waitFor(() => expect(h.sm.state).toBe('live'));
    expect(fake!.ctx.chains).toHaveLength(4); // outbox, ledger, quarantine, failures
  });

  it('a budgetId missing from the space halts config:budget_not_found, never live', async () => {
    budgetsInDb = [4];
    try {
      await configure();
      const { h } = await start();
      await h.ready;
      await vi.waitFor(() => expect(calls).toContain('haltWith:config:budget_not_found'));
      expect(h.sm.state).toBe('halted');
    } finally {
      budgetsInDb = [1];
    }
  });

  it('a 200 with a non-JSON body at the version check halts bootstrap_failed:bad_response, no retry loop', async () => {
    await configure();
    const http = fakeHttp({
      versionLatest: vi.fn(async () => {
        throw new BadResponse('/version/latest');
      }),
    });
    const { h } = await start([], {}, http);
    await h.ready;
    await vi.waitFor(() => expect(calls).toContain('haltWith:bootstrap_failed:bad_response'));
    expect(http.versionLatest).toHaveBeenCalledTimes(1);
  });

  it("core's relative FX fetch (/api/...) resolves against config.url", async () => {
    const seen: string[] = [];
    globalThis.fetch = (async (u: string | URL | Request) => {
      seen.push(String(u));
      return new Response('{}');
    }) as typeof fetch;
    await configure();
    const { h } = await start();
    await h.ready;
    await fetch('/api/v1/exchange-rates?base=USD&symbols=EUR');
    expect(seen).toEqual(['http://budgero.test/api/v1/exchange-rates?base=USD&symbols=EUR']);
  });

  it('a failing halts.log trim does not stop startup', async () => {
    await configure();
    await mkdir(join(dir, 'halts.log')); // readFile -> EISDIR
    const { h } = await start();
    await h.ready;
    await vi.waitFor(() => expect(h.sm.state).toBe('live'));
  });

  it('reads open (info.readsOpen) only after an activation without a verdict', async () => {
    await configure();
    const startApi = vi.fn(async () => ({ close: async () => {} }));
    const { h } = await start([], { startApi });
    await h.ready;
    const ctx = (
      startApi.mock.calls[0] as unknown as [
        { info: { readsOpen?: boolean }; coordinator(): unknown },
      ]
    )[0];
    expect(ctx.info.readsOpen).toBe(true);
    expect(ctx.coordinator()).toBe(fake!.coordinator);
    await h.stop();
    const startApi2 = vi.fn(async () => ({ close: async () => {} }));
    const { h: h2 } = await start([], { startApi: startApi2 }, fakeHttp(), async (c) => {
      c.sm.halt('bootstrap_failed:decrypt');
    });
    await h2.ready;
    expect(
      (startApi2.mock.calls[0] as unknown as [{ info: { readsOpen?: boolean } }])[0].info.readsOpen
    ).toBeUndefined();
  });

  it('not configured ⇒ state not_configured, API up, no activation', async () => {
    const startApi = vi.fn(async () => ({ close: async () => {} }));
    const { h, http } = await start([], { startApi });
    await h.ready;
    expect(h.sm.state).toBe('not_configured');
    expect(startApi).toHaveBeenCalled();
    expect(http.versionLatest).not.toHaveBeenCalled();
    expect(fake).toBeUndefined();
  });
});

describe('version check', () => {
  it('version transport error ⇒ state bootstrapping and a retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    await configure();
    const http = fakeHttp();
    http.versionLatest.mockRejectedValueOnce(new TransportFailure('ECONNREFUSED'));
    const { h } = await start([], {}, http);
    await vi.waitFor(() => expect(http.versionLatest).toHaveBeenCalledTimes(1), { interval: 1 });
    await flush();
    expect(h.sm.state).toBe('bootstrapping');
    expect(http.login).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await h.ready;
    expect(http.versionLatest).toHaveBeenCalledTimes(2);
    expect(http.login).toHaveBeenCalled();
  });

  it.each(['unknown', 'v9.9.9'])(
    "a different build (%s) is no halt: logged once as 'server version differs', shown in /v1/status",
    async (server) => {
      await configure();
      let port = 0;
      const http = fakeHttp({ versionLatest: vi.fn(async () => ({ build_version: server })) });
      const { h } = await start(
        [],
        {
          startApi: async (ctx) => {
            const api = await startApi({ ...ctx, port: 0 });
            port = api.port;
            return api;
          },
        },
        http
      );
      await h.ready;
      expect(h.sm.haltReason).toBeUndefined();
      expect(http.login).toHaveBeenCalled();
      expect(fake!.activate).toHaveBeenCalled();
      const differs = (process.stdout.write as unknown as ReturnType<typeof vi.fn>).mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.includes('server version differs'));
      expect(differs).toHaveLength(1);
      expect(JSON.parse(differs[0]!)).toMatchObject({ server, bundled: 'dev' });
      const status = await fetch(`http://127.0.0.1:${port}/v1/status`, {
        headers: { authorization: `Bearer ${'a'.repeat(20)}` },
      });
      expect(await status.json()).toMatchObject({ serverVersion: server, bundledVersion: 'dev' });
    }
  );

  it('a 404 at the version check (not a Budgero API) ⇒ halt version_mismatch, no login', async () => {
    await configure();
    const http = fakeHttp({
      versionLatest: vi.fn(async () => {
        throw new ServerFailure(404, 'not found');
      }),
    });
    const { h } = await start([], {}, http);
    await h.ready;
    expect(h.sm.haltReason).toBe('version_mismatch');
    expect(http.login).not.toHaveBeenCalled();
  });

  it('halted version_mismatch (an answer without build_version): /healthz 503, /v1/status 200 with state halted and reason version_mismatch, process does not exit', async () => {
    await configure();
    let port = 0;
    const exit = vi.fn();
    const http = fakeHttp({ versionLatest: vi.fn(async () => ({})) });
    const { h } = await start(
      [],
      {
        exit: exit as never,
        startApi: async (ctx) => {
          const api = await startApi({ ...ctx, port: 0 });
          port = api.port;
          return api;
        },
      },
      http
    );
    await h.ready;
    await flush();
    const get = (path: string) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        headers: { authorization: `Bearer ${'a'.repeat(20)}` },
      });
    expect((await get('/healthz')).status).toBe(503);
    const status = await get('/v1/status');
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ state: 'halted', reason: 'version_mismatch' });
    expect(exit).not.toHaveBeenCalled();
  });

  it('--bench accepts any server version too', async () => {
    await configure();
    const http = fakeHttp({ versionLatest: vi.fn(async () => ({ build_version: 'v9.9.9' })) });
    const { h } = await start(['--bench'], {}, http);
    await h.ready;
    expect(h.sm.haltReason).toBeUndefined();
    expect(fake!.activate).toHaveBeenCalled();
  });
});

describe('auth: accessKey', () => {
  const ACCESS = `bgk_${Buffer.alloc(32, 9).toString('base64url')}`;
  const KEYCFG = { url: 'http://budgero.test', auth: 'accessKey', spaceId: SPACE, budgetId: 1 };
  async function configureKey(cfg: object = KEYCFG) {
    await writeFile(join(dir, 'config.json'), JSON.stringify(cfg));
    await secret('access.key', `${ACCESS}\n`);
    await secret('space.key', Buffer.alloc(32, 7).toString('base64'));
    await secret('tokens', `alice:admin:${'a'.repeat(20)}\n`);
  }

  it('no login and no refresh: the key is the bearer for HTTP and the WebSocket', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    await configureKey();
    let getToken: (() => string | null) | undefined;
    const http = fakeHttp();
    const { h } = await start([], { http: (o) => ((getToken = o.getToken), http) as never }, http);
    await h.ready;
    expect(http.login).not.toHaveBeenCalled();
    expect(fake!.activate).toHaveBeenCalled();
    expect(getToken!()).toBe(ACCESS);
    expect(await fake!.ctx.getToken()).toBe(ACCESS); // the WebSocket URL's ?token=
    await vi.advanceTimersByTimeAsync(40 * 86_400_000);
    expect(http.login).not.toHaveBeenCalled();
  });

  it('the first WebSocket 401 halts auth_failed (a revoked key never comes back)', async () => {
    await configureKey();
    const http = fakeHttp();
    const { h } = await start([], {}, http);
    await h.ready;
    ws.onUpgradeStatus(401);
    await vi.waitFor(() => expect(h.sm.haltReason).toBe('auth_failed'));
    expect(http.login).not.toHaveBeenCalled();
  });

  it('a read-only key worker installs the shim read-only (mutation frames refused)', async () => {
    await configureKey({ ...KEYCFG, readOnly: true });
    const { h } = await start();
    await h.ready;
    expect(ws.readOnly).toBe(true);
  });

  it('a password config still logs in', async () => {
    await configure();
    const { h, http } = await start();
    await h.ready;
    expect(http.login).toHaveBeenCalledWith('u', 'pw');
  });
});

describe('port 0', () => {
  it('binds 127.0.0.1 on a free port and writes it to api-port (0600); a stale api-port is cleared first', async () => {
    await configure({ ...GOOD, port: 0 });
    await writeFile(join(dir, 'api-port'), '1\n');
    let seenAtStart: boolean | undefined;
    let port = 0;
    const { h } = await start([], {
      startApi: async (ctx) => {
        seenAtStart = existsSync(join(dir, 'api-port'));
        const api = await startApi(ctx);
        port = api.port;
        return api;
      },
    });
    await h.ready;
    expect(seenAtStart).toBe(false);
    expect(port).toBeGreaterThan(0);
    expect(await readFile(join(dir, 'api-port'), 'utf8')).toBe(`${port}\n`);
    expect((await stat(join(dir, 'api-port'))).mode & 0o777).toBe(0o600);
    const r = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(r.status).toBe(200);
  });
});

describe('ledger prune', () => {
  const OLD = '2026-01-01T00:00:00.000Z';
  const ledgerKeys = async () =>
    (
      JSON.parse(await readFile(join(dir, 'ledger.json'), 'utf8')) as {
        records: { key: string }[];
      }
    ).records.map((r) => r.key);

  it('prunes terminal records older than 30 days at startup and every 24 h', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      now: new Date('2026-06-01T00:00:00Z'),
    });
    const fresh = new Date('2026-05-20T00:00:00Z').toISOString(); // pruned once 30 days pass
    await configure(WRITABLE, {
      'ledger.json': {
        records: [
          { ...record([{ opId: 'o1', state: 'acked' }]), key: 'old', updatedAt: OLD },
          { ...record([{ opId: 'o2', state: 'acked' }]), key: 'fresh', updatedAt: fresh },
        ],
      },
    });
    const { h } = await start();
    await vi.waitFor(async () => expect(await ledgerKeys()).toEqual(['fresh']), { interval: 1 });
    await h.ready;
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(await ledgerKeys()).toEqual(['fresh']);
    await vi.advanceTimersByTimeAsync(20 * 24 * 3_600_000);
    await vi.waitFor(async () => expect(await ledgerKeys()).toEqual([]), { interval: 1 });
  });
});

describe('login', () => {
  it('login 401 ⇒ halt auth_failed', async () => {
    await configure();
    const http = fakeHttp({
      login: vi.fn(async () => {
        throw new AuthFailure();
      }),
    });
    const { h } = await start([], {}, http);
    await h.ready;
    expect(h.sm.haltReason).toBe('auth_failed');
    expect(fake!.activate).not.toHaveBeenCalled();
  });

  it('token refresh scheduled before expiry (fake timers)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    await configure();
    const http = fakeHttp();
    http.login.mockImplementation(async () => ({
      token: `tok${http.login.mock.calls.length}`,
      expiresAt: Date.now() + 10 * 60_000,
    }));
    const { h } = await start([], {}, http);
    await vi.waitFor(() => expect(fake?.activate).toHaveBeenCalled(), { interval: 1 });
    await h.ready;
    expect(await fake!.ctx.getToken()).toBe('tok1');
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1_000);
    expect(http.login).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(http.login).toHaveBeenCalledTimes(2);
    expect(await fake!.ctx.getToken()).toBe('tok2');
  });

  it.each(['halted', 'shutting_down'] as const)(
    'no token refresh fires once %s (fake timers)',
    async (end) => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      await configure();
      const http = fakeHttp();
      http.login.mockImplementation(async () => ({
        token: 'tok',
        expiresAt: Date.now() + 10 * 60_000,
      }));
      const { h } = await start([], {}, http);
      await vi.waitFor(() => expect(fake?.activate).toHaveBeenCalled(), { interval: 1 });
      await h.ready;
      if (end === 'halted') h.sm.halt('access_denied');
      else h.sm.set('shutting_down');
      await vi.advanceTimersByTimeAsync(40 * 24 * 3600_000);
      expect(http.login).toHaveBeenCalledTimes(1);
    }
  );

  it('a refresh transport retry landing after a halt does not re-arm (fake timers)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    await configure();
    const http = fakeHttp();
    let release!: () => void;
    http.login
      .mockImplementationOnce(async () => ({ token: 'tok', expiresAt: Date.now() + 10 * 60_000 }))
      .mockImplementationOnce(
        () =>
          new Promise((_, rej) => {
            release = () => rej(new TransportFailure('ECONNRESET'));
          })
      );
    const { h } = await start([], {}, http);
    await vi.waitFor(() => expect(fake?.activate).toHaveBeenCalled(), { interval: 1 });
    await h.ready;
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000); // refresh in flight
    expect(http.login).toHaveBeenCalledTimes(2);
    h.sm.halt('access_denied');
    release();
    await vi.advanceTimersByTimeAsync(40 * 24 * 3600_000);
    expect(http.login).toHaveBeenCalledTimes(2);
  });
});

describe('activation (real coordinator)', () => {
  async function startReal(http: ReturnType<typeof fakeHttp>) {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    let halt: ReturnType<typeof vi.fn> | undefined;
    const { h } = await start(
      [],
      {
        buildCoordinator: ((ctx: CoordinatorCtx) => {
          const b = realBuildCoordinator(ctx);
          halt = vi.spyOn(b.coordinator, 'halt') as never;
          built = b;
          return b;
        }) as never,
      },
      http
    );
    await h.ready;
    return { h, exit, halt: () => halt! };
  }

  it('download transport failure ⇒ coordinator.halt then exit 78', async () => {
    await configure();
    const http = fakeHttp({
      downloadBlob: vi.fn(async () => {
        throw new TransportFailure('ECONNRESET');
      }),
    });
    const { exit, halt } = await startReal(http);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(78));
    expect(halt()).toHaveBeenCalledWith('retry_bootstrap');
    expect(halt().mock.invocationCallOrder[0]).toBeLessThan(exit.mock.invocationCallOrder[0]);
    expect(readExitInfo(dir)?.reason).toBe('retry_bootstrap');
  });

  it('download 422 with body ⇒ halt bootstrap_failed:download', async () => {
    await configure();
    const http = fakeHttp({
      downloadBlob: vi.fn(async () => {
        throw new ServerFailure(422, '{"error":"bad"}');
      }),
    });
    const { h, exit } = await startReal(http);
    await vi.waitFor(() => expect(h.sm.haltReason).toBe('bootstrap_failed:download'));
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('durable files at startup', () => {
  it('truncated quarantine.json ⇒ exit 1 config:quarantine.json', async () => {
    await configure(GOOD, { 'quarantine.json': '{"entries": [' });
    const { h } = await start();
    await h.ready;
    expect(exitCodes).toEqual([1]);
    expect(readExitInfo(dir)?.reason).toBe('config:quarantine.json');
  });

  it('exit-info exists after exit 1 (invalid config), and a stale one is cleared first', async () => {
    await writeFile(
      join(dir, 'exit-info'),
      JSON.stringify({ code: 77, reason: 'stale', at: 'x', uptime_s: 1 })
    );
    await configure({ ...GOOD, port: 70000 });
    const { h } = await start();
    await h.ready;
    expect(exitCodes).toEqual([1]);
    expect(readExitInfo(dir)).toEqual({
      code: 1,
      reason: 'config:port',
      at: expect.any(String),
      uptime_s: expect.any(Number),
    });
  });

  it.skipIf(process.getuid?.() === 0)(
    'unwritable dir with a stale exit-info ⇒ exit 1 config:dir, not uncaught',
    async () => {
      await configure(GOOD, { 'exit-info': { code: 77, reason: 'stale', at: 'x', uptime_s: 1 } });
      await chmod(dir, 0o500);
      try {
        const { h } = await start();
        await h.ready;
        expect(exitCodes).toEqual([1]);
        const out = vi
          .mocked(process.stdout.write)
          .mock.calls.map((c) => String(c[0]))
          .join('');
        expect(out).toContain('"reason":"config:dir"');
        expect(out).toContain('cannot write');
      } finally {
        await chmod(dir, 0o700);
      }
    }
  );

  it("last_exit is the previous run's exit-info, read before it is cleared; absent or corrupt ⇒ undefined", async () => {
    const prev = { code: 77, reason: 'blob_newer', at: '2026-11-25T10:00:00.000Z', uptime_s: 12 };
    await configure(GOOD, { 'exit-info': prev });
    const startApi = vi.fn(async () => ({ close: async () => {} }));
    const { h } = await start([], { startApi });
    await h.ready;
    const lastExit = () =>
      (startApi.mock.calls.at(-1) as unknown as [{ info: { lastExit: unknown } }])[0].info.lastExit;
    expect(lastExit()).toEqual(prev);
    expect(existsSync(join(dir, 'exit-info'))).toBe(false);
    await h.stop();
    await writeFile(join(dir, 'exit-info'), '{not json');
    const { h: h2 } = await start([], { startApi });
    await h2.ready;
    expect(lastExit()).toBeUndefined();
  });
});

describe('outbox and ledger at startup', () => {
  it('non-empty outbox at startup ⇒ restoring, reads 503, exit 75 after drain', async () => {
    await configure(WRITABLE, { 'outbox.json': [m('a')] });
    let api: Awaited<ReturnType<typeof startApi>> | undefined;
    const { h } = await start([], {
      startApi: async (ctx) => (api = await startApi({ ...ctx, port: 0 })),
    });
    await h.ready;
    await flush();
    expect(h.sm.state).toBe('restoring'); // a settled catch-up does not leave it
    expect(h.sm.reason).toBe('startup_drain');
    const read = await fetch(`http://127.0.0.1:${api!.port}/v1/accounts`, {
      headers: { authorization: `Bearer ${'a'.repeat(20)}` },
    });
    expect(read.status).toBe(503);
    expect(calls.some((c) => c.startsWith('exit:'))).toBe(false);
    await fake!.ctx.outbox.save(SPACE, []); // the server acked the entry
    expect(calls).toContain('exit:75:drain_complete');
    await fake!.ctx.outbox.save(SPACE, []);
    expect(fake!.exit).toHaveBeenCalledTimes(1);
    await api!.close();
  });

  it('empty outbox ⇒ no startup drain, live', async () => {
    await configure(WRITABLE);
    const { h } = await start();
    await h.ready;
    await vi.waitFor(() => expect(h.sm.state).toBe('live'));
    expect(h.sm.startupDrain).toBe(false);
  });

  it('ledger nacked op present in outbox ⇒ outbox_blocked and activate never called', async () => {
    await configure(WRITABLE, {
      'outbox.json': [m('a')],
      'ledger.json': { records: [record([{ opId: 'a', state: 'nacked' }])] },
    });
    const startApiSpy = vi.fn(async () => ({ close: async () => {} }));
    const { h, http } = await start([], { startApi: startApiSpy });
    await h.ready;
    expect(h.sm.state).toBe('outbox_blocked');
    expect(h.sm.reason).toBe('nack_blocked');
    expect(
      (startApiSpy.mock.calls[0] as unknown as [{ nacks: { divergent: boolean } }])[0].nacks
        .divergent
    ).toBe(true);
    expect(http.versionLatest).not.toHaveBeenCalled();
    expect(fake).toBeUndefined();
    expect(existsSync(join(dir, 'halts.log'))).toBe(false);
  });

  it('blocking nack ⇒ outbox_blocked, /healthz 503, status nack_blocked; admin drop ⇒ exit 75, next start live', async () => {
    await configure(WRITABLE, {
      'outbox.json': [m('a')],
      'ledger.json': { records: [record([{ opId: 'a', state: 'nacked' }])] },
    });
    let api: Awaited<ReturnType<typeof startApi>> | undefined;
    const { h } = await start([], {
      startApi: async (ctx) => (api = await startApi({ ...ctx, port: 0 })),
    });
    await h.ready;
    const req = (method: string, path: string) =>
      fetch(`http://127.0.0.1:${api!.port}${path}`, {
        method,
        headers: { authorization: `Bearer ${'a'.repeat(20)}` },
      });
    expect(h.sm.state).toBe('outbox_blocked');
    const health = await req('GET', '/healthz');
    expect(health.status).toBe(503);
    expect(await health.json()).toEqual({ state: 'outbox_blocked', reason: 'nack_blocked' });
    expect(await (await req('GET', '/v1/status')).json()).toMatchObject({
      state: 'outbox_blocked',
      reason: 'nack_blocked',
      outbox_size: 1,
    });
    const drop = await req('POST', '/v1/admin/outbox/a/drop');
    expect(drop.status).toBe(200);
    expect(await drop.json()).toEqual({ dropped: ['a'] });
    await vi.waitFor(() => expect(exitCodes).toEqual([75]));
    expect(readExitInfo(dir)).toMatchObject({ code: 75, reason: 'admin_drop', outbox_size: 0 });
    await api!.close();
    const { h: h2 } = await start();
    await h2.ready;
    await vi.waitFor(() => expect(h2.sm.state).toBe('live'));
  });

  it('ledger reconcile appends a queued op missing from the outbox', async () => {
    await configure(WRITABLE, {
      'ledger.json': { records: [record([{ opId: 'b', state: 'queued' }])] },
    });
    const { h } = await start();
    await h.ready;
    const outbox = JSON.parse(await readFile(join(dir, 'outbox.json'), 'utf8')) as { id: string }[];
    expect(outbox.map((e) => e.id)).toEqual(['b']);
    expect(h.sm.startupDrain).toBe(true);
  });

  it('ops present at startup are marked drained; their dequeue is a plain ack', async () => {
    const rec = record([
      { opId: 'a', state: 'queued' },
      { opId: 'b', state: 'queued' },
      { opId: 'c', state: 'intent' },
    ]);
    await configure(WRITABLE, { 'outbox.json': [m('a')], 'ledger.json': { records: [rec] } }); // b appended by reconcile
    const { h } = await start();
    await h.ready;
    const ledger = async () =>
      (JSON.parse(await readFile(join(dir, 'ledger.json'), 'utf8')) as { records: (typeof rec)[] })
        .records[0]!;
    expect((await ledger()).ops.map((o) => (o as { drained?: boolean }).drained)).toEqual([
      true,
      true,
      undefined,
    ]);
    await fake!.ctx.outbox.save(SPACE, []); // implicit acks, no recorded version
    const after = await ledger();
    expect(after.reordered).toBe(false);
    expect(after.ops.map((o) => o.state)).toEqual(['acked', 'acked', 'intent']);
    expect(calls).toContain('exit:75:drain_complete');
  });

  it('a failing dequeue save (ledger write) halts durable_write_failed before rejecting; the entry stays in outbox.json', async () => {
    await configure(WRITABLE, {
      'outbox.json': [m('a')],
      'ledger.json': { records: [record([{ opId: 'a', state: 'queued' }])] },
    });
    const { h } = await start();
    await h.ready;
    vi.spyOn(fake!.ctx.writes!.ledger, 'upsert').mockRejectedValue(new Error('EIO'));
    let haltedAtReject = '';
    await fake!.ctx.outbox.save(SPACE, []).catch(() => {
      haltedAtReject = String(h.sm.haltReason);
    });
    expect(haltedAtReject).toBe('durable_write_failed');
    expect(calls).toContain('haltWith:durable_write_failed');
    const outbox = JSON.parse(await readFile(join(dir, 'outbox.json'), 'utf8')) as { id: string }[];
    expect(outbox.map((e) => e.id)).toEqual(['a']);
  });

  it('readOnly + outbox ⇒ exit 1 outbox_in_readonly', async () => {
    await configure(GOOD, { 'outbox.json': [m('a')] }); // readOnly by default
    const { h, http } = await start();
    await h.ready;
    expect(exitCodes).toEqual([1]);
    expect(readExitInfo(dir)?.reason).toBe('outbox_in_readonly');
    expect(http.versionLatest).not.toHaveBeenCalled();
  });

  it('truncated ledger.json ⇒ exit 1 config:ledger.json', async () => {
    await configure(WRITABLE, { 'ledger.json': '{"records": [' });
    const { h } = await start();
    await h.ready;
    expect(exitCodes).toEqual([1]);
    expect(readExitInfo(dir)?.reason).toBe('config:ledger.json');
  });

  it('the shim gets readOnly from the config', async () => {
    await configure(WRITABLE);
    const { h } = await start();
    await h.ready;
    expect(ws.readOnly).toBe(false);
  });
});

describe('websocket wiring', () => {
  it('blob check newer server version on open ⇒ exit 77', async () => {
    await configure();
    const http = fakeHttp({ getDatabaseState: vi.fn(async () => ({ version: 9 })) });
    const { h } = await start([], {}, http);
    await h.ready;
    ws.onOpen();
    await vi.waitFor(() => expect(calls).toContain('exit:77:blob_newer'));
    expect(h.sm.state).toBe('restoring');
    expect(h.blobCheckPassed()).toBe(false);
    expect(fake!.rules.onSocketOpenOrClose).toHaveBeenCalled();
  });

  it('blob check equal version ⇒ blobCheckPassed', async () => {
    await configure();
    const { h } = await start(
      [],
      {},
      fakeHttp({ getDatabaseState: vi.fn(async () => ({ version: 5 })) })
    );
    await h.ready;
    ws.onOpen();
    await vi.waitFor(() => expect(h.blobCheckPassed()).toBe(true));
  });

  it('blob check transport failure ⇒ blobCheckPassed false, no exit, retried on next open', async () => {
    await configure();
    const http = fakeHttp();
    const { h } = await start([], {}, http);
    await h.ready;
    http.getDatabaseState
      .mockRejectedValueOnce(new TransportFailure('timeout'))
      .mockResolvedValueOnce({ version: 5, mutation_version: 0 });
    const before = http.getDatabaseState.mock.calls.length;
    ws.onOpen();
    await vi.waitFor(() => expect(fake!.rules.onSocketOpenOrClose).toHaveBeenCalledTimes(1));
    expect(h.blobCheckPassed()).toBe(false);
    expect(h.sm.scheduled).toBeNull();
    ws.onOpen();
    await vi.waitFor(() => expect(h.blobCheckPassed()).toBe(true));
    expect(http.getDatabaseState.mock.calls.length - before).toBe(2);
  });

  it('out_of_band frame ⇒ restoring and exit 77 at once', async () => {
    await configure();
    const { h } = await start();
    await h.ready;
    ws.onFrameIn({ type: 'sync_state_changed', version: 3, out_of_band: true } as WsMessage);
    expect(h.sm.state).not.toBe('restoring'); // not newer than blobVersion 5
    expect(calls.filter((c) => c.startsWith('exit:'))).toEqual([]);
    ws.onFrameIn({ type: 'sync_state_changed', version: 6, out_of_band: true } as WsMessage);
    expect(h.sm.state).toBe('restoring');
    // the 77 is decided on the frame: upstream's own restore may wait 5.5 s (a download ran < 5 s ago)
    expect(calls.filter((c) => c.startsWith('exit:'))).toEqual(['exit:77:out_of_band']);
  });

  it('onUpgradeStatus 401 twice ⇒ auth_failed (first one refreshes the token)', async () => {
    await configure();
    const { h, http } = await start();
    await h.ready;
    ws.onUpgradeStatus(401);
    await vi.waitFor(() => expect(http.login).toHaveBeenCalledTimes(2));
    expect(h.sm.haltReason).toBeUndefined();
    ws.onUpgradeStatus(401);
    await vi.waitFor(() => expect(h.sm.haltReason).toBe('auth_failed'));
  });

  it('upgrade 426/404/403 and close reasons map to halts', async () => {
    const cases: [(o: WebSocketShimOptions) => void, string][] = [
      [(o) => o.onUpgradeStatus(426), 'protocol_426'],
      [(o) => o.onUpgradeStatus(404), 'space_reset'],
      [(o) => o.onUpgradeStatus(403), 'ws_forbidden'],
      [(o) => o.onCloseReason('space_reset', 4000), 'space_reset'],
      [(o) => o.onCloseReason('member_removed', 4001), 'access_denied'],
      [(o) => o.onCloseReason('blocked', 4001), 'access_denied'],
    ];
    await configure();
    for (const [fire, reason] of cases) {
      const { h } = await start();
      await h.ready;
      fire(ws);
      await vi.waitFor(() => expect(h.sm.haltReason).toBe(reason));
    }
  });

  it('onCloseReason member_removed ⇒ access_denied, then rules notified', async () => {
    await configure();
    const { h } = await start();
    await h.ready;
    ws.onCloseReason('member_removed', 4001);
    expect(h.sm.haltReason).toBe('access_denied');
    expect(fake!.rules.onSocketOpenOrClose).toHaveBeenCalled();
  });
});

describe('shutdown and fatal paths', () => {
  it('SIGTERM ⇒ halt, chains settled, exit 143', async () => {
    await configure();
    const { h } = await start();
    await h.ready;
    const settled = vi.spyOn(fake!.ctx.chains[0]!, 'settled');
    process.emit('SIGTERM');
    await vi.waitFor(() => expect(exitCodes).toEqual([143]));
    expect(h.sm.state).toBe('shutting_down');
    expect(fake!.coordinator.halt).toHaveBeenCalledWith('shutdown');
    expect(settled).toHaveBeenCalled();
    expect(readExitInfo(dir)?.reason).toBe('term');
  });

  it('uncaught exception ⇒ exit-info uncaught + exit 1', async () => {
    await configure();
    const { h } = await start();
    await h.ready;
    process.emit('uncaughtException', new Error('boom'));
    expect(exitCodes).toEqual([1]);
    expect(readExitInfo(dir)?.reason).toBe('uncaught');
  });

  it("crashAt('snapshot_download') exits 137 with exit-info reason crash_at:snapshot_download", async () => {
    await configure();
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const { h } = await start(['--crash-at=snapshot_download'], {}, fakeHttp(), async () =>
      crashAt('snapshot_download')
    );
    await h.ready;
    expect(exit).toHaveBeenCalledWith(137);
    expect(readExitInfo(dir)?.reason).toBe('crash_at:snapshot_download');
  });

  it('unknown --crash-at point ⇒ exit 1 config:crash-at', async () => {
    await configure();
    const { h } = await start(['--crash-at=nope']);
    await h.ready;
    expect(exitCodes).toEqual([1]);
    expect(readExitInfo(dir)?.reason).toBe('config:crash-at');
  });
});

describe('single instance', () => {
  it('lock held by another host: exit 1 with exit-info config:locked', async () => {
    await configure();
    await writeFile(
      join(dir, 'worker.lock'),
      JSON.stringify({ hostname: 'other-host', pid: 1, heartbeatAt: Date.now() })
    );
    // a live holder on another host keeps its heartbeat fresh while we wait (virtual clock)
    let clock = Date.now();
    const lockMe = () => ({
      hostname: 'me',
      pid: 2,
      now: () => clock,
      isAlive: () => false,
      sleep: async (ms: number) => {
        clock += ms;
        await writeFile(
          join(dir, 'worker.lock'),
          JSON.stringify({ hostname: 'other-host', pid: 1, heartbeatAt: clock })
        );
      },
    });
    const { h } = await start([], { lockMe });
    await h.ready;
    expect(exitCodes).toEqual([1]);
    expect(readExitInfo(dir)).toMatchObject({ reason: 'config:locked' });
  });
});

describe('admin retry', () => {
  it('quarantine retry answers 200 before the rebuild exit runs', async () => {
    const key = 'bad-1';
    await configure(GOOD, {
      'quarantine.json': {
        entries: [
          { key, error: { name: 'E', message: 'm' }, at: 'x', acked: false, covered: false },
        ],
      },
    });
    let api: Awaited<ReturnType<typeof startApi>> | undefined;
    const { h } = await start([], {
      startApi: async (ctx) => (api = await startApi({ ...ctx, port: 0 })),
    });
    await h.ready;
    await vi.waitFor(() => expect(h.sm.state).toBe('live'));
    // the real rebuild can reach process.exit within the tick: simulate it by dropping every socket
    fake!.exit.mockImplementation(() => {
      calls.push('exit');
      void api!.close();
    });
    const res = await fetch(`http://127.0.0.1:${api!.port}/v1/admin/quarantine/${key}/retry`, {
      method: 'POST',
      headers: { authorization: `Bearer ${'a'.repeat(20)}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ key, removed: true });
    await vi.waitFor(() => expect(calls).toContain('exit'));
    expect(fake!.exit).toHaveBeenCalledWith(77, 'quarantine_retry');
  });
});
