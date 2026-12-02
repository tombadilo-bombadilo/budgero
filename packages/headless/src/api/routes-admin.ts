import type { ApiCtx } from '../startup.js';
import { json, NOT_FOUND, type Route } from './result.js';

const hasEntry = (ctx: ApiCtx, key: string) => ctx.quarantine!.entries().some((e) => e.key === key);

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
      ctx.exit(77, 'quarantine_retry');
      return json(200, { key, removed: true });
    },
  },
];
