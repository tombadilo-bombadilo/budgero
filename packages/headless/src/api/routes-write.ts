import type { IncomingMessage } from 'node:http';
import { SchemaError, validateArgs } from '../writes/schemas.js';
import { bodyHash } from '../writes/canonical.js';
import { decide } from '../writes/ledger-rules.js';
import { assertOwnership } from '../writes/ownership.js';
import { assertAppRules } from '../writes/app-rules.js';
import {
  addTransaction,
  addTransfer,
  checkAssignment,
  deleteTransaction,
  moveMoney,
  patchTransaction,
  putAssigned,
  type OpCall,
  type Plan,
} from '../writes/wrappers.js';
import type { ApiCtx } from '../startup.js';
import { idempotencyKey, readJsonBody } from './body.js';
import { tierOf } from './op-policy.js';
import { json, NOT_READY, type Result, type Route } from './result.js';
import { budgetFor, readServices } from './routes-read.js';

export const CREATE_OPS = [
  'transactions.add',
  'categories.create',
  'categoryGroups.create',
  'accounts.create',
  'recurring.create',
  'transactions.addTransfer',
];

type Body = Record<string, unknown>;
type Build = (params: string[], body: Body, budgetId: number, ctx: ApiCtx) => Plan | Result;

/** Ledger peek (key_reuse first), ownership + live checks (only when the request can execute), then the engine. */
async function submit(
  ctx: ApiCtx,
  key: string,
  method: string,
  path: string,
  body: Body,
  plan: Plan,
  budgetId: number
): Promise<Result> {
  // a retry the record answers must not depend on the current DB (a delete's row is gone)
  const rec = ctx.ledger!.byKey(key);
  if (rec !== undefined && rec.bodyHash !== bodyHash(method, path, body))
    return json(422, { error: 'key_reuse' }); // needs no DB
  const answerable = rec !== undefined && decide(rec, rec.bodyHash).kind !== 'reexecute';
  let { ops } = plan;
  let deleted: number[] | undefined;
  // outbox_blocked never returns to live in-process: nothing can execute, the engine answers (202 blocked / 503)
  if (!answerable && ctx.sm.state !== 'outbox_blocked') {
    const services = readServices(ctx);
    if (services) {
      const own = (xs: OpCall[]) => {
        for (const o of xs) {
          try {
            assertOwnership(o.op, o.args, services, budgetId); // validated copies
            assertAppRules(o.op, o.args, services, budgetId, o.hint);
          } catch (e) {
            throw e instanceof SchemaError && e.field === 'newValue' && o.field
              ? new SchemaError(
                  o.field,
                  e.message === 'invalid argument: newValue' ? undefined : e.message
                )
              : e;
          }
        }
        return xs;
      };
      ops = own(ops);
      if (plan.live) ops = own(plan.live(services));
      if (plan.deletes) deleted = plan.deletes(services);
    } else return NOT_READY; // live checks need the DB
  }
  const generated: { transferId?: string; deleted?: number[] } = {};
  // kept with the record, so a retry answered from the ledger lists them too (the rows are gone by then)
  deleted = rec?.generated.deleted ?? deleted;
  if (deleted) generated.deleted = deleted;
  for (const o of ops) {
    if (o.op !== 'transactions.addTransfer') continue;
    // read outside the write lock: a racing loser is answered from the winner's record, so a spare UUID is harmless
    // a retry re-executes with the id the record already holds, never a fresh one
    generated.transferId = rec?.generated.transferId ?? globalThis.crypto.randomUUID(); // the generator the op registry uses
    o.args.transferId = generated.transferId;
  }
  const res = await ctx.writes!.execute({
    key,
    method,
    path,
    body,
    ops: ops.map(({ op, args }) => ({ op, args, create: CREATE_OPS.includes(op) })),
    generated,
  });
  // DELETE: every row the delete removed (a transfer's other leg, a split's mirrors), on an applied answer
  if (
    deleted &&
    (res.status === 200 || res.status === 202) &&
    res.body &&
    typeof res.body === 'object'
  )
    return { ...res, body: { ...(res.body as object), deleted } };
  return res;
}

/** A write route: Idempotency-Key, body, `build` (policy + schemas), then `submit`. */
function writeRoute(method: string, path: RegExp, build: Build, readBody = true): Route {
  return {
    method,
    path,
    kind: 'write',
    handle: async (ctx, params, q, req) => {
      try {
        const key = idempotencyKey(req!);
        const body = (readBody ? await readJsonBody(req!) : {}) as Body;
        const budgetId = budgetFor(ctx, q);
        if (typeof budgetId !== 'number') return budgetId;
        const plan = build(params, body, budgetId, ctx);
        if ('status' in plan) return plan;
        return await submit(ctx, key, method, hashedPath(req!, q), body, plan, budgetId);
      } catch (e) {
        if (e instanceof SchemaError)
          return json(422, { error: 'schema', field: e.field, message: e.message });
        throw e;
      }
    },
  };
}
/**
 * The path the idempotency hash covers: the pathname, plus `?budgetId=` when the request named a budget, so
 * the same key sent for another budget is key_reuse. A request without it keeps the plain path (and its record).
 */
const hashedPath = (req: IncomingMessage, q: URLSearchParams) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  const b = q.get('budgetId');
  return b === null ? path : `${path}?budgetId=${b}`;
};

const STRICT = { overAssign: false, overspend: false };

export const writeRoutes: Route[] = [
  writeRoute('POST', /^\/v1\/ops\/([^/]+)$/, ([op], body, budgetId, ctx) => {
    const tier = tierOf(op!);
    if (tier === 'closed' || (tier === 'destructive' && !ctx.config!.allowDestructive))
      return json(403, { error: 'policy' });
    const o: OpCall = { op: op!, args: validateArgs(op!, body, { budgetId }) };
    // the generic op gets the PUT's checks; overriding them takes the PUT's flags
    if (op === 'monthlyBudgets.upsertAssignment')
      return {
        ops: [o],
        live: (s) => {
          checkAssignment(s, o.args, STRICT);
          return [o];
        },
      };
    return { ops: [o] };
  }),
  writeRoute('POST', /^\/v1\/transactions$/, (_p, body, b) => addTransaction(body, b)),
  writeRoute('PATCH', /^\/v1\/transactions\/([^/]+)$/, ([id], body, b) =>
    patchTransaction(id!, body, b)
  ),
  writeRoute(
    'DELETE',
    /^\/v1\/transactions\/([^/]+)$/,
    ([id], _body, b) => deleteTransaction(id!, b),
    false
  ),
  writeRoute('POST', /^\/v1\/transfers$/, (_p, body, b) => addTransfer(body, b)),
  writeRoute('PUT', /^\/v1\/months\/([^/]+)\/categories\/([^/]+)\/assigned$/, ([m, id], body, b) =>
    putAssigned(m!, id!, body, b)
  ),
  // issued by the endpoint: batchUpsertAssignments bypasses the destructive tier
  writeRoute('POST', /^\/v1\/months\/([^/]+)\/move$/, ([m], body, b) => moveMoney(m!, body, b)),
];
