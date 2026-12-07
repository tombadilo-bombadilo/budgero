import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WS from 'ws';
import {
  MutationEncryption,
  SNAPSHOT_DATA_FORMAT_VERSION,
  SYNC_PROTOCOL_VERSION,
  compressAndEncryptDatabase,
  decryptAndDecompressDatabase,
  encodeSpaceKey,
  generateSpaceKey,
  mutationFormatVersion,
} from '@budgero/runtime';
import type { DatabaseAdapter } from '@budgero/core/database/interface.js';
import {
  BENCH_ORIGIN,
  BENCH_TOKENS,
  diffDumps,
  runHeadless,
  type Dump,
  type HeadlessHandle,
  type RunHeadlessOpts,
} from '../bench/index.js';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { servicesFor } from '../src/platform/services.js';
import { buildWebSocketUrl } from '../src/platform/websocket.js';

/** What a headless needs to boot against a space (BenchSpace satisfies it). */
export interface SpaceCreds {
  user: string;
  password: string;
  token: string;
  spaceId: string;
  spaceKey: Uint8Array;
  spaceKeyB64: string;
  budgetId: number;
}

export async function waitUntil<T>(
  what: string,
  fn: () => Promise<T | undefined | false> | T | undefined | false,
  timeoutMs = 30_000,
  everyMs = 100
): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v !== undefined && v !== false) return v as T;
    } catch (e) {
      last = (e as Error).message;
    }
    if (Date.now() > end)
      throw new Error(
        `timeout (${timeoutMs} ms): ${what}${last ? `; last error ${String(last)}` : ''}`
      );
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** mulberry32: the seeded PRNG of the kill scenario (seed printed, reproducible). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function call<T>(
  base: string,
  path: string,
  init: {
    method?: string;
    token?: string;
    json?: unknown;
    headers?: Record<string, string>;
    body?: Uint8Array;
  } = {}
): Promise<{ status: number; body: T; headers: Headers }> {
  // a fresh client IP: the server rate-limits auth per X-Forwarded-For (see ProxyOpts.spreadClientIps)
  const headers: Record<string, string> = {
    Origin: BENCH_ORIGIN,
    'X-Forwarded-For': `10.250.${(Math.random() * 256) | 0}.${(Math.random() * 256) | 0}`,
    ...init.headers,
  };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.json !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base.replace(/\/+$/, '') + path, {
    method: init.method ?? 'GET',
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    /* binary or plain text */
  }
  return { status: res.status, body: body as T, headers: res.headers };
}

async function ok<T>(
  base: string,
  path: string,
  init: Parameters<typeof call>[2] = {}
): Promise<T> {
  const r = await call<T>(base, path, init);
  if (r.status >= 300)
    throw new Error(
      `${init.method ?? 'GET'} ${path}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`
    );
  return r.body;
}

/** The bytes the server serves for a space's current blob: status, bound header, version. */
export async function blobHeaders(
  serverUrl: string,
  token: string,
  spaceId: string
): Promise<Headers> {
  const r = await call(serverUrl, `/database/blob?space_id=${encodeURIComponent(spaceId)}`, {
    token,
    headers: { 'X-Budgero-Protocol': String(SYNC_PROTOCOL_VERSION) },
  });
  if (r.status !== 200) throw new Error(`GET /database/blob: ${r.status}`);
  return r.headers;
}

export async function databaseState(
  serverUrl: string,
  token: string,
  spaceId: string
): Promise<{ version: number; mutation_version?: number; encryption_key_version?: number }> {
  return ok(serverUrl, `/database/state?space_id=${encodeURIComponent(spaceId)}`, { token });
}

/** POST /database/blob as api-client blobApi.uploadBlob (what a peer's save does). */
export async function uploadSnapshot(
  serverUrl: string,
  s: Pick<SpaceCreds, 'token' | 'spaceId' | 'spaceKey'>,
  bytes: Uint8Array,
  opts: { version?: number; mutationVersion?: number; keyVersion?: number }
): Promise<{ version: number }> {
  const { encrypted } = await compressAndEncryptDatabase(bytes, encodeSpaceKey(s.spaceKey));
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'X-Data-Format-Version': String(SNAPSHOT_DATA_FORMAT_VERSION),
    'X-Budgero-Protocol': String(SYNC_PROTOCOL_VERSION),
    'X-Encryption-Key-Version': String(opts.keyVersion ?? 1),
  };
  if (opts.version !== undefined) headers['X-Database-Version'] = String(opts.version);
  if (opts.mutationVersion !== undefined)
    headers['X-Mutation-Version'] = String(opts.mutationVersion);
  return ok(serverUrl, `/database/blob?space_id=${encodeURIComponent(s.spaceId)}`, {
    method: 'POST',
    token: s.token,
    headers,
    body: encrypted,
  });
}

/**
 * A throwaway space with no Peer (one Peer per process): register, create the space, a DB with one
 * budget (as `budgets.create` would leave it, no mutation logged), uploaded as a snapshot bound at 0.
 */
export async function rawSpace(serverUrl: string): Promise<SpaceCreds & { blobVersion: number }> {
  const user = `bench-raw-${randomBytes(4).toString('hex')}`;
  const password = `Pw-${randomBytes(9).toString('base64url')}`;
  const { token } = await ok<{ token: string }>(serverUrl, '/auth/local/register', {
    method: 'POST',
    json: { name: user, username: user, password },
  });
  const space = await ok<{ space_id: string }>(serverUrl, '/budget-spaces', {
    method: 'POST',
    token,
    json: { display_name: 'Bench raw' },
  });
  const spaceKey = generateSpaceKey();
  const db = await createHeadlessDatabase();
  const budgetId = await servicesFor(db).budgets.createBudget({
    name: 'Raw',
    space_id: space.space_id,
    display_currency: 'EUR',
    badge_icon: '💰',
    number_format: '$1,096.56',
    create_default_categories: true,
  } as never);
  const s = {
    user,
    password,
    token,
    spaceId: space.space_id,
    spaceKey,
    spaceKeyB64: Buffer.from(spaceKey).toString('base64'),
    budgetId,
  };
  const { version } = await uploadSnapshot(serverUrl, s, await db.backup(), { mutationVersion: 0 });
  return { ...s, blobVersion: version };
}

/**
 * Posts one mutation frame to the server as a raw client of the space's user (no local apply, no offline queue):
 * how the bench plants a server-side mutation while the headless is down. `payload` is encrypted with
 * the space key as the runtime's encryptPayload does; `encryptedPayload` is sent verbatim.
 */
export async function injectMutation(
  serverUrl: string,
  s: Pick<SpaceCreds, 'token' | 'spaceId' | 'spaceKey'>,
  m: { op: string; args: Record<string, unknown> } | { encryptedPayload: string },
  /** The mutation id; a fresh `bench-<uuid>` by default. */
  mutationId?: string
): Promise<{ id: string; version: number }> {
  const encryptedPayload =
    'encryptedPayload' in m
      ? m.encryptedPayload
      : await (
          await MutationEncryption.fromSpaceKey(s.spaceKey)
        ).encryptMutation({ v: mutationFormatVersion(m.op, m.args), op: m.op, args: m.args });
  const id = mutationId ?? `bench-${randomUUID()}`;
  const ws = new WS(buildWebSocketUrl(serverUrl, s.spaceId, s.token, randomUUID()), {
    headers: { Origin: BENCH_ORIGIN },
  });
  try {
    return await new Promise<{ id: string; version: number }>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`inject ${id}: no ack in 10 s`)), 10_000);
      ws.on('unexpected-response', (_q, res) => {
        clearTimeout(t);
        reject(new Error(`inject: upgrade ${res.statusCode}`));
      });
      ws.on('error', (e) => {
        clearTimeout(t);
        reject(e);
      });
      ws.on('open', () =>
        ws.send(
          JSON.stringify({
            type: 'mutation',
            id,
            baseVersion: 0,
            timestamp: new Date(),
            spaceId: s.spaceId,
            encryptedPayload,
          })
        )
      );
      ws.on('message', (d) => {
        const f = JSON.parse(d.toString()) as {
          type: string;
          mutationId?: string;
          hash?: string;
          id?: string;
          version?: number;
          code?: string;
        };
        if (f.type === 'mutation_ack' && (f.mutationId ?? f.hash) === id) {
          clearTimeout(t);
          resolve({ id, version: Number(f.version) });
        }
        if (f.type === 'mutation_nack' && (f.id ?? f.mutationId) === id) {
          clearTimeout(t);
          reject(new Error(`inject: nack ${f.code}`));
        }
      });
    });
  } finally {
    ws.terminate();
  }
}

export async function benchDir(tag: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `hl-bench-${tag}-`));
}

/** runHeadless for a space through `url` (a proxy), bundle in --bench mode. */
export async function startHeadless(
  s: SpaceCreds,
  url: string,
  o: {
    dir?: string;
    crashAt?: string;
    tag?: string;
    config?: Partial<RunHeadlessOpts['config']>;
  } = {}
): Promise<HeadlessHandle> {
  return runHeadless({
    dir: o.dir ?? (await benchDir(o.tag ?? 'h')),
    config: { url, user: s.user, spaceId: s.spaceId, budgetId: s.budgetId, ...o.config },
    secrets: { password: s.password, spaceKeyB64: s.spaceKeyB64, tokens: BENCH_TOKENS },
    bench: true,
    crashAt: o.crashAt,
    echo: process.env.HEADLESS_BENCH_ECHO === '1',
  });
}

export async function waitLive(h: HeadlessHandle, timeoutMs = 60_000): Promise<void> {
  try {
    await h.waitState('live', timeoutMs);
  } catch (e) {
    throw new Error(
      `${(e as Error).message}\n--- headless output (tail) ---\n${h.output().slice(-5000)}`
    );
  }
}

export async function api<T = unknown>(
  h: HeadlessHandle,
  path: string,
  init: {
    method?: string;
    role?: 'read' | 'write' | 'admin';
    body?: unknown;
    idempotencyKey?: string;
    timeoutMs?: number;
  } = {}
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${h.token(init.role ?? 'admin')}`,
  };
  if (init.idempotencyKey) headers['idempotency-key'] = init.idempotencyKey;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`http://127.0.0.1:${h.port}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(init.timeoutMs ?? 5000),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

export interface LogEntry {
  id: string;
  version: number;
  op: string;
  args: Record<string, unknown>;
}

/**
 * The server's mutation log (`GET /sync/mutations`, newest first, <= 100 per page) decrypted with the space
 * key, oldest first: every entry with version < `before` (default: the whole log). The bench's own call,
 * straight to the server, never through a proxy.
 */
export async function serverLog(
  serverUrl: string,
  s: Pick<SpaceCreds, 'token' | 'spaceId' | 'spaceKey'>,
  before?: number
): Promise<LogEntry[]> {
  const enc = await MutationEncryption.fromSpaceKey(s.spaceKey);
  const out: LogEntry[] = [];
  let cursor = before;
  for (;;) {
    const q = new URLSearchParams({ space_id: s.spaceId, limit: '100' });
    if (cursor !== undefined) q.set('before', String(cursor));
    const page = await ok<{
      entries: { id: string; version: number; encrypted_payload?: string; op?: string }[];
    }>(serverUrl, `/sync/mutations?${q}`, { token: s.token });
    for (const e of page.entries) {
      const m = e.encrypted_payload
        ? ((await enc.decryptMutation(e.encrypted_payload)) as {
            op: string;
            args: Record<string, unknown>;
          })
        : { op: e.op ?? '', args: {} };
      out.push({ id: e.id, version: e.version, op: m.op, args: m.args });
    }
    if (page.entries.length < 100) break;
    cursor = Math.min(...page.entries.map((e) => e.version));
    if (cursor <= 1) break;
  }
  return out.sort((a, b) => a.version - b.version);
}

/** The space's current snapshot as a DB (what a fresh device would download). */
export async function snapshotDb(
  serverUrl: string,
  s: Pick<SpaceCreds, 'token' | 'spaceId' | 'spaceKey'>
): Promise<DatabaseAdapter> {
  const r = await fetch(
    `${serverUrl.replace(/\/+$/, '')}/database/blob?space_id=${encodeURIComponent(s.spaceId)}`,
    {
      headers: {
        Origin: BENCH_ORIGIN,
        Authorization: `Bearer ${s.token}`,
        'X-Budgero-Protocol': String(SYNC_PROTOCOL_VERSION),
      },
    }
  );
  if (r.status !== 200) throw new Error(`GET /database/blob: ${r.status}`);
  const { decrypted } = await decryptAndDecompressDatabase(
    new Uint8Array(await r.arrayBuffer()),
    encodeSpaceKey(s.spaceKey)
  );
  const db = await createHeadlessDatabase(decrypted);
  servicesFor(db);
  return db as unknown as DatabaseAdapter;
}

/** The headless DB as the peer's went through: createHeadlessDatabase (migrations) + ServiceManager.initialize. */
export async function headlessDb(h: HeadlessHandle): Promise<DatabaseAdapter> {
  const db = await createHeadlessDatabase(await h.debugDb());
  servicesFor(db);
  return db as unknown as DatabaseAdapter;
}

export function historyIds(db: DatabaseAdapter): Set<string> {
  return new Set(
    (db.prepare('SELECT MutationID FROM mutation_history').all() as { MutationID: string }[]).map(
      (r) => r.MutationID
    )
  );
}

/** Throws with the per-table diff, so a failure names the rows. */
export function expectSameDump(
  peer: Dump,
  headless: Dump,
  peerHist: Set<string>,
  headlessHist: Set<string>
): void {
  const diffs = diffDumps(peer, headless);
  const onlyPeer = [...peerHist].filter((x) => !headlessHist.has(x));
  const onlyHeadless = [...headlessHist].filter((x) => !peerHist.has(x));
  if (diffs.length || onlyPeer.length || onlyHeadless.length) {
    throw new Error(
      `dump differs: ${JSON.stringify({ diffs: diffs.slice(0, 5), mutation_history: { onlyPeer, onlyHeadless } }).slice(0, 4000)}`
    );
  }
}
