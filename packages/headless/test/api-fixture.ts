import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MutationPayload } from '@budgero/runtime';
import type { HeadlessConfig, Token } from '../src/config.js';
import { Mutex } from '../src/locks.js';
import { startApi } from '../src/api/server.js';
import type { LedgerRecord } from '../src/platform/ledger.js';
import { Quarantine } from '../src/platform/quarantine.js';
import { StateMachine, type HeadlessState } from '../src/state.js';
import type { ApiCtx } from '../src/startup.js';

export const TOKENS: Token[] = [
  { name: 'r', role: 'read', token: 'read-token-0123456789' },
  { name: 'w', role: 'write', token: 'write-token-0123456789' },
  { name: 'a', role: 'admin', token: 'admin-token-0123456789' },
];
export const [READ, WRITE, ADMIN] = TOKENS.map((t) => t.token) as [string, string, string];
export const BUDGET = 1;

export const entry = (id: string): MutationPayload =>
  ({
    id,
    baseVersion: 0,
    op: 'transactions.add',
    args: {},
    timestamp: new Date(),
    spaceId: 'space',
  }) as MutationPayload;

export const record = (key: string, ops: LedgerRecord['ops']): LedgerRecord => ({
  key,
  bodyHash: 'h',
  nonce: 'n',
  base: 0,
  reordered: false,
  partial: false,
  generated: {},
  ops,
});
export const CONFIG: HeadlessConfig = {
  url: 'http://budgero.test',
  user: 'u',
  spaceId: 'space',
  budgetId: BUDGET,
  readOnly: true,
  allowDestructive: false,
  port: 0,
};

export interface Fixture {
  ctx: ApiCtx;
  port: number;
  exits: [number, string][];
  halts: string[];
  req(
    method: string,
    path: string,
    token?: string,
    signal?: AbortSignal,
    init?: { headers?: Record<string, string>; body?: string }
  ): Promise<Response>;
  close(): Promise<void>;
}

/** A real server on an ephemeral port over real stores in a temp dir. */
export async function apiFixture(
  opts: {
    state?: HeadlessState;
    db?: unknown;
    readsOpen?: boolean;
    seed?: (ctx: Required<Pick<ApiCtx, 'quarantine'>>) => Promise<void>;
    over?: Partial<ApiCtx>;
  } = {}
): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), 'hl-api-'));
  const sm = new StateMachine();
  sm.state = opts.state ?? 'live';
  const exits: [number, string][] = [];
  const halts: string[] = [];
  let ctx: ApiCtx = {
    sm,
    dir,
    port: 0,
    tokens: [],
    info: { bundledVersion: 'dev', readsOpen: opts.readsOpen },
    applyPhaseLock: new Mutex(),
    coordinator: () =>
      opts.db
        ? { getDatabase: () => opts.db, getSyncDiagnostics: () => ({ cursor: 42 }) }
        : undefined,
    exit: (code, reason) => void exits.push([code, reason]),
    halt: async (reason) => {
      halts.push(reason);
      sm.halt(reason);
    },
  };
  if (sm.state !== 'not_configured') {
    const quarantine = new Quarantine(dir);
    await opts.seed?.({ quarantine });
    ctx = { ...ctx, tokens: TOKENS, config: CONFIG, quarantine };
  }
  ctx = { ...ctx, ...opts.over };
  const server = await startApi(ctx);
  return {
    ctx,
    port: server.port,
    exits,
    halts,
    req: (method, path, token, signal, init) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        method,
        signal,
        body: init?.body,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init?.headers },
      }),
    close: async () => {
      await server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
