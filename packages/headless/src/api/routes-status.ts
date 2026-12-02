import { log } from '../logging.js';
import { countHalts } from '../platform/halts.js';
import { servicesFor } from '../platform/services.js';
import type { HeadlessState } from '../state.js';
import type { ApiCtx } from '../startup.js';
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
  const db = ctx.coordinator()?.getDatabase?.();
  const s = db ? servicesFor(db as object) : undefined;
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
    live_since: liveSince.get(ctx) ?? null,
    last_exit: last ? { code: last.code, reason: last.reason, at: last.at } : null,
    rules_in_budget: rulesInBudget(ctx),
    restores_inproc_24h: await countHalts(dir, 'restore_inproc', DAY_MS),
    quarantined: (ctx.quarantine?.entries() ?? []).map(
      ({ key, version, op, error, acked, covered }) => ({
        key,
        version: version ?? null,
        op: op ?? null,
        error,
        acked,
        covered,
      })
    ),
    versions: { server: info.serverVersion ?? null, bundled: info.bundledVersion },
  };
}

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
