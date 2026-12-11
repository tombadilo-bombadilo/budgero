import { log } from '../logging.js';
import type { ApiCtx } from '../startup.js';
import { keyRef } from '../writes/canonical.js';
import { json, NOT_FOUND, type Result, type Route } from './result.js';

// no store (not_configured): dispatch 404s first, this keeps the routes safe on their own
const hasEntry = (ctx: ApiCtx, key: string) =>
  ctx.quarantine?.entries().some((e) => e.key === key) ?? false;

/** Request-scoped drop of a nacked record's ops still in the outbox, then exit 75. */
async function drop(ctx: ApiCtx, id: string): Promise<Result> {
  const { ledger, outbox } = ctx;
  if (!ledger?.byOpId(id) || !outbox) return NOT_FOUND;
  const release = await ctx.applyPhaseLock.acquire(); // an op mid-apply would rewrite the id into outbox.json
  try {
    const rec = ledger.byOpId(id); // re-read under the lock
    const inOutbox = outbox.currentIds();
    if (
      ctx.sm.state !== 'outbox_blocked' ||
      !rec ||
      !inOutbox.has(id) ||
      !rec.ops.some((o) => o.state === 'nacked' && inOutbox.has(o.opId))
    )
      return json(409, { error: 'state' });
    outbox.rejectSaves(); // until exit
    await Promise.all([outbox.chain.settled(), ledger.chain.settled(), ctx.quarantine?.settled()]);
    const ids = rec.ops.filter((o) => outbox.currentIds().has(o.opId)).map((o) => o.opId);
    const dropped = new Set(ids);
    try {
      await ledger.upsert({
        ...rec,
        ops: rec.ops.map((o) => (dropped.has(o.opId) ? { ...o, state: 'dropped' } : o)),
      }); // one write
      await outbox.dropIds(ids);
    } catch (err) {
      log('error', 'admin drop: durable write failed', { err, record: keyRef(rec.key) });
      await ctx.halt('durable_write_failed');
      return json(500, { error: 'durable_write_failed' });
    }
    log('info', 'admin drop', { record: keyRef(rec.key), dropped: ids.length });
    // the drop is durable: the exit only waits for the answer (or a client that already left)
    return { ...json(200, { dropped: ids }), after: () => ctx.exit(75, 'admin_drop') };
  } finally {
    release();
  }
}

export const adminRoutes: Route[] = [
  {
    method: 'POST',
    path: /^\/v1\/admin\/quarantine\/([^/]+)\/ack$/,
    kind: 'admin',
    handle: async (ctx, [key]) => {
      if (!hasEntry(ctx, key!)) return NOT_FOUND;
      await ctx.quarantine!.ack(key!);
      return json(200, { key, acked: true });
    },
  },
  {
    method: 'POST',
    path: /^\/v1\/admin\/quarantine\/([^/]+)\/retry$/,
    kind: 'admin',
    states: ['live'],
    handle: async (ctx, [key]) => {
      if (!hasEntry(ctx, key!)) return NOT_FOUND;
      await ctx.quarantine!.remove(key!);
      ctx.sm.set('restoring', 'quarantine_retry'); // reads close until the rebuild re-applies the op
      return {
        ...json(200, { key, removed: true }),
        after: () => ctx.exit(77, 'quarantine_retry'),
      };
    },
  },
  {
    method: 'POST',
    path: /^\/v1\/admin\/outbox\/([^/]+)\/drop$/,
    kind: 'admin',
    states: ['outbox_blocked'],
    handle: (ctx, [id]) => drop(ctx, id!),
  },
];
