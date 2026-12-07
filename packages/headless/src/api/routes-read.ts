import type { Services } from '@budgero/core/browser';
import { servicesFor } from '../platform/services.js';
import type { ApiCtx } from '../startup.js';
import { CLOSED_PREFIXES, OP_POLICY } from './op-policy.js';
import { json, NOT_FOUND, NOT_READY, type Result, type Route } from './result.js';

/** Services over the coordinator's live DB (shared with the op registry); undefined until a DB is open. */
export function readServices(ctx: ApiCtx): Services | undefined {
  const db = ctx.coordinator()?.getDatabase?.();
  return db ? servicesFor(db as object) : undefined;
}

/** Reads open in live, or in bootstrapping once the activation report was accepted (then stale). */
export function readsOpen(ctx: ApiCtx): boolean {
  return (
    ctx.sm.state === 'live' || (ctx.sm.state === 'bootstrapping' && ctx.info.readsOpen === true)
  );
}

const bad = (field: string): Result => json(400, { error: 'schema', field });
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const ID = /^[1-9]\d{0,15}$/;
const MAX_LIMIT = 1000;
export const BUDGET_NOT_FOUND = json(404, { error: 'budget_not_found' });

/** The budgets of the configured space (one connection covers all of them). */
export function spaceBudgets(s: Services, ctx: ApiCtx) {
  return s.budgets.getAllBudgets(ctx.config!.spaceId);
}

/**
 * The budget a request is for: `?budgetId=` when given (it must be a budget of the space, else 404
 * budget_not_found), else config.budgetId (the default budget). Without an open DB only the default is known.
 */
export function budgetFor(ctx: ApiCtx, q: URLSearchParams): number | Result {
  const raw = q.get('budgetId');
  const fallback = ctx.config!.budgetId;
  if (raw === null) return fallback;
  if (!ID.test(raw)) return BUDGET_NOT_FOUND;
  const id = Number(raw);
  const s = readServices(ctx);
  if (!s) return id === fallback ? id : NOT_READY;
  return spaceBudgets(s, ctx).some((b) => b.ID === id) ? id : BUDGET_NOT_FOUND;
}

type Reader = (
  s: Services,
  budgetId: number,
  params: string[],
  q: URLSearchParams,
  ctx: ApiCtx
) => Result | unknown;

/** Wraps a read: services present, budget-scoped (`?budgetId=` or the default), `{data, stale}` envelope. */
function read(path: RegExp, fn: Reader, scoped = true): Route {
  return {
    method: 'GET',
    path,
    kind: 'read',
    handle: (ctx, params, q) => {
      const s = readServices(ctx);
      if (!s || !ctx.config) return NOT_READY;
      const budgetId = scoped ? budgetFor(ctx, q) : ctx.config.budgetId;
      if (typeof budgetId !== 'number') return budgetId;
      const out = fn(s, budgetId, params, q, ctx);
      if (out && typeof out === 'object' && 'status' in out && 'body' in out) return out as Result;
      return json(200, { data: out, stale: ctx.sm.state !== 'live' });
    },
  };
}

function listTransactions(s: Services, budgetId: number, q: URLSearchParams): Result | unknown {
  const num = (k: string) => (q.has(k) ? (ID.test(q.get(k)!) ? Number(q.get(k)) : NaN) : undefined);
  const account = num('account');
  const category = num('category');
  for (const [k, v] of [
    ['account', account],
    ['category', category],
  ] as const)
    if (Number.isNaN(v)) return bad(k);
  const since = q.get('since');
  const until = q.get('until');
  if (since !== null && !ISO_DATE.test(since)) return bad('since');
  if (until !== null && !ISO_DATE.test(until)) return bad('until');
  const cleared = q.get('cleared');
  if (cleared !== null && cleared !== 'true' && cleared !== 'false') return bad('cleared');
  const limitRaw = q.get('limit');
  if (limitRaw !== null && !ID.test(limitRaw)) return bad('limit');
  const limit = Math.min(limitRaw === null ? 100 : Number(limitRaw), MAX_LIMIT);
  const offsetRaw = q.get('offset') ?? '0';
  if (!/^\d{1,15}$/.test(offsetRaw)) return bad('offset');
  const payee = q.get('payee');
  // shortcut: filters in memory over the budget's rows; move to SQL if budgets grow past ~100k rows
  const rows = s.transactions
    .getAllTransactionsDetailed(budgetId)
    .filter(
      (t) =>
        !t.IsProjected &&
        (account === undefined || t.AccountID === account) &&
        (category === undefined || t.CategoryID === category) &&
        (payee === null || t.Payee === payee) &&
        (since === null || t.Date >= since) &&
        (until === null || t.Date <= until) &&
        (cleared === null || Boolean(t.Cleared || t.Reconciled) === (cleared === 'true'))
    );
  const offset = Number(offsetRaw);
  return rows.slice(offset, offset + limit).map((t) => withSplits(s, t));
}

/** A split row reads as Category "Split": its lines (category, amounts, memo) come along under `splits`. */
function withSplits<T extends { ID: number; Category?: string | null }>(
  s: Services,
  t: T
): T | (T & { splits: unknown[] }) {
  if (t.Category !== 'Split') return t;
  const splits = s.splits.getSplits(t.ID).map((l) => ({
    categoryId: l.CategoryID ?? null,
    category: l.CategoryName ?? null,
    transferAccountId: l.TransferAccountID ?? null,
    outflow: l.OutflowConverted,
    inflow: l.InflowConverted,
    memo: l.Memo,
    payee: l.Payee ?? '',
  }));
  return { ...t, splits };
}

export const readRoutes: Route[] = [
  read(
    /^\/v1\/budgets$/,
    (s, _b, _p, _q, ctx) =>
      spaceBudgets(s, ctx).map((b) => ({
        id: b.ID,
        name: b.Name,
        ...(b.DisplayCurrency ? { currency: b.DisplayCurrency } : {}),
        isDefault: b.ID === ctx.config!.budgetId,
      })),
    false
  ),
  read(/^\/v1\/accounts$/, (s, b) => s.accounts.listAccounts(b)),
  read(/^\/v1\/category-groups$/, (s, b) => s.categories.getAllCategoryGroups(b)),
  read(/^\/v1\/categories$/, (s, b) => s.categories.getAllCategories(b)),
  read(/^\/v1\/payees$/, (s, b) => s.payees.getPayeesWithUsage(b)),
  read(/^\/v1\/transactions$/, (s, b, _p, q) => listTransactions(s, b, q)),
  read(/^\/v1\/transactions\/([^/]+)$/, (s, b, [id]) => {
    if (!ID.test(id!)) return NOT_FOUND;
    const t = s.transactions
      .getAllTransactionsDetailed(b)
      .find((t) => t.ID === Number(id) && !t.IsProjected);
    return t ? withSplits(s, t) : NOT_FOUND;
  }),
  read(/^\/v1\/months\/([^/]+)$/, (s, b, [month]) => {
    if (!MONTH.test(month!)) return bad('month');
    return {
      month,
      categories: s.monthlyBudgets.getMonthlyBudget(month!, b),
      readyToAssign: s.monthlyBudgets.getReadyToAssignBreakdown(b, month), // process TZ
    };
  }),
  read(/^\/v1\/recurring$/, (s, b) => s.recurring.listRecurringTransactions(b)),
  read(
    /^\/v1\/ops$/,
    (_s, _b, _p, _q, ctx) => ({
      ...OP_POLICY,
      closedPrefixes: CLOSED_PREFIXES,
      allowDestructive: ctx.config!.allowDestructive,
    }),
    false
  ),
];
