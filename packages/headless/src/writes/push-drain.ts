// Push API queue drain: what the web app does at startup (AppRuntime.processPushQueue), done by the headless so a
// pushed transaction reaches every reader without someone opening the browser. Each item goes through the write
// engine (ledger, gate, outbox) under the web app's own mutation id `pushq_<item id>`: if the browser drains the
// same item too, the server's UNIQUE(space_id, id) keeps one copy.
// shortcut: continuous rules do not run on a drained item (the REST pipeline runs none, M1), while the web app's
// drain runs them; and a web app that drains the same item in the same second can keep its own row until it reloads.
// Upgrade when pushes rely on rules, or if the race shows up.
import { normalizeMutationPayload } from '@budgero/runtime';
import type { Services } from '@budgero/core/browser';
import {
  asPushedArgs,
  pushMatchReview,
  withoutInvalidPushTime,
  withPushIdentity,
} from '@budgero/ops';
import type { Result } from '../api/result.js';
import { log } from '../logging.js';
import { CREATE_OPS } from '../api/routes-write.js';
import type { WriteRequest } from './engine.js';

export interface PushItem {
  id: string;
  message_id?: string;
  encrypted_payload: string;
}

/** The ops the Push API accepts (server push.go `supported_opcodes`) plus the review a matched add becomes. */
const PUSH_OPS = new Set([
  'transactions.add',
  'transactions.updateByRef',
  'transactions.deleteByRef',
  'transactions.addTransfer',
  'transactions.deleteTransfer',
  'bankSync.addReviews',
]);

export interface PushDrainDeps {
  queue(): Promise<PushItem[]>;
  ack(id: string, status: 'processed' | 'failed'): Promise<void>;
  decrypt(payload: string): Promise<{ v?: number; op: string; args: Record<string, unknown> }>;
  services(): Services | undefined;
  /** The local DB already holds this mutation id (the web app drained the item but its ack was lost). */
  applied(id: string): boolean;
  /** The write ledger has a record for this key: this headless executed the item, the ledger knows its fate. */
  recorded(key: string): boolean;
  execute(req: WriteRequest): Promise<Result>;
  /** The budgets of the space: an item for any of them is drained (one connection covers every budget). */
  budgetIds(): number[];
  /** Item ids whose 422 was already logged (kept across passes by the caller): each is logged once. */
  refused?: Set<string>;
}

export interface DrainOutcome {
  processed: number;
  failed: number;
  left: number;
}

/**
 * One pass over the pending items. An item the headless cannot judge (undecryptable, newer format, an op or a
 * budget not of this space) stays pending for the web app, and so does one the engine refused in prepare (422):
 * the web app, with rules and a fresher view, may still apply it, and a `failed` ack would drop it for good.
 * Only an item the engine executed (200) or the admin dropped (409) is acked. A closed gate (503) ends the pass.
 */
export async function drainPushQueue(d: PushDrainDeps): Promise<DrainOutcome> {
  const out: DrainOutcome = { processed: 0, failed: 0, left: 0 };
  for (const item of await d.queue()) {
    let op: string;
    let args: Record<string, unknown>;
    try {
      ({ op, args } = normalizeMutationPayload(await d.decrypt(item.encrypted_payload)));
    } catch (err) {
      log('warn', 'push drain: item left for the web app', {
        item: item.id,
        why: 'decrypt',
        err: { name: (err as Error)?.name },
      });
      out.left++;
      continue;
    }
    if (typeof op !== 'string' || !args || typeof args !== 'object') {
      out.left++;
      continue;
    }
    args = withoutInvalidPushTime(op, args);
    if (op === 'transactions.add' && item.message_id) {
      args = withPushIdentity(args, item.message_id);
      const review = pushMatchReview(d.services() as Parameters<typeof pushMatchReview>[0], args);
      if (review) {
        op = 'bankSync.addReviews';
        args = review;
      }
    }
    if (Array.isArray(args.splits)) args = asPushedArgs(args);
    // updateByRef / deleteByRef / deleteTransfer carry no budgetId (they address a pushed row)
    if (
      !PUSH_OPS.has(op) ||
      (args.budgetId !== undefined && !d.budgetIds().includes(Number(args.budgetId)))
    ) {
      log('warn', 'push drain: item left for the web app', { item: item.id, why: 'scope', op });
      out.left++;
      continue;
    }
    const opId = `pushq_${item.id}`;
    // the ledger first: an op of ours still in the outbox is `applied` locally long before the server acks it
    if (!d.recorded(opId) && d.applied(opId)) {
      await d.ack(item.id, 'processed');
      out.processed++;
      continue;
    }
    const r = await d.execute({
      key: opId,
      method: 'PUSH',
      path: `/push/queue/${item.id}`,
      body: { id: item.id },
      opIds: [opId],
      ops: [{ op, args, create: CREATE_OPS.includes(op) }],
    });
    if (r.status === 503) {
      out.left++;
      break;
    }
    if (r.status === 200) {
      await d.ack(item.id, 'processed');
      out.processed++;
    } else if (r.status === 409) {
      await d.ack(item.id, 'failed'); // dropped by the admin
      out.failed++;
    } else {
      // 422: refused, left for the web app (retried every pass, logged once). 202: not dequeued yet, the next
      // pass answers it from the ledger
      if (r.status === 422 && !d.refused?.has(item.id)) {
        d.refused?.add(item.id);
        log('warn', 'push drain: item left for the web app', {
          item: item.id,
          why: 'refused',
          op,
          field: (r.body as { field?: unknown } | undefined)?.field,
        });
      }
      out.left++;
    }
  }
  return out;
}
