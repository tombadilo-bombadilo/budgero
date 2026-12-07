import { log } from '../logging.js';
import { countHalts } from '../platform/halts.js';
import type { OpState } from '../platform/ledger.js';
import type { HeadlessState } from '../state.js';
import type { ApiCtx } from '../startup.js';
import { readServices } from './routes-read.js';
import { json, NOT_FOUND, NOT_READY, type Route } from './result.js';

const DAY_MS = 86_400_000;
const HEALTHY: ReadonlySet<HeadlessState> = new Set([
  'not_configured',
  'bootstrapping',
  'restoring',
  'live',
]);

const liveSince = new WeakMap<ApiCtx, string>();

/** live_since: when the worker last entered `live` (cleared on leaving it). */
export function trackLiveSince(ctx: ApiCtx): void {
  if (ctx.sm.state === 'live') liveSince.set(ctx, new Date().toISOString());
  ctx.sm.onStateChange((state) => {
    if (state === 'live') liveSince.set(ctx, new Date().toISOString());
    else liveSince.delete(ctx);
  });
}

function rulesInBudget(ctx: ApiCtx): number {
  const s = readServices(ctx);
  if (!s || !ctx.config) return 0;
  try {
    return s.rules
      .listRules(ctx.config.budgetId)
      .filter((r) => r.enabled && r.mode === 'continuous').length;
  } catch (err) {
    log('warn', 'status: rule count failed', { err });
    return 0;
  }
}

export async function statusBody(ctx: ApiCtx) {
  const { sm, info, dir } = ctx;
  const last = info.lastExit;
  return {
    state: sm.state,
    reason: sm.reason ?? null,
    stale: sm.state !== 'live',
    cursor: ctx.coordinator()?.getSyncDiagnostics()?.cursor ?? null,
    outbox_size: ctx.outbox?.currentIds().size ?? 0,
    outbox_divergent: ctx.nacks?.divergent ?? false,
    last_nack: ctx.nacks?.last ?? null,
    live_since: liveSince.get(ctx) ?? null,
    last_exit: last ? { code: last.code, reason: last.reason, at: last.at } : null,
    rules_in_budget: rulesInBudget(ctx),
    restores_inproc_24h: await countHalts(dir, 'restore_inproc', DAY_MS),
    quarantined: (ctx.quarantine?.entries() ?? []).map(
      ({ key, version, op, error, acked, covered, tainted }) => ({
        key,
        version: version ?? null,
        op: op ?? null,
        error,
        acked,
        covered,
        tainted: tainted ?? false,
      })
    ),
    versions: { server: info.serverVersion ?? null, bundled: info.bundledVersion },
    // the same pair under the names the CLI reads; a difference is fine (logged once at startup)
    serverVersion: info.serverVersion ?? null,
    bundledVersion: info.bundledVersion,
  };
}

// intent and queued both mean "not answered by the server yet"
const PUBLIC_STATE: Partial<Record<OpState, string>> = { intent: 'pending', queued: 'pending' };

export const statusRoutes: Route[] = [
  {
    method: 'GET',
    path: /^\/healthz$/,
    kind: 'healthz',
    handle: ({ sm }) =>
      json(HEALTHY.has(sm.state) ? 200 : 503, { state: sm.state, reason: sm.reason ?? null }),
  },
  {
    method: 'GET',
    path: /^\/v1\/status$/,
    kind: 'status',
    handle: async (ctx) => json(200, await statusBody(ctx)),
  },
  {
    method: 'GET',
    path: /^\/v1\/mutations\/([^/]+)$/,
    kind: 'mutation',
    handle: (ctx, [id]) => {
      const rec = ctx.ledger?.byOpId(id!);
      const op = rec?.ops.find((o) => o.opId === id);
      if (!rec || !op) return NOT_FOUND;
      return json(200, {
        id,
        state: PUBLIC_STATE[op.state] ?? op.state,
        version: op.version ?? null,
        reordered: rec.reordered,
      });
    },
  },
  {
    // bench only: the live DB bytes, for comparing against a peer's dump
    method: 'GET',
    path: /^\/v1\/debug\/db$/,
    kind: 'admin',
    handle: async (ctx) => {
      if (ctx.bench !== true) return NOT_FOUND;
      const db = ctx.coordinator()?.getDatabase?.() as
        { backup(): Uint8Array | Promise<Uint8Array> } | undefined;
      return db ? json(200, await db.backup()) : NOT_READY;
    },
  },
];
