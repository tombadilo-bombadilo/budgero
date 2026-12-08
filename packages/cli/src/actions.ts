// The write actions shared by the CLI commands and the MCP tools. Amounts arrive as Decimals and are
// converted here, once the account's (transactions) or the budget's (assignments) currency is known.

import { ApiError, type ApiClient, type WriteResult } from './api.js';
import { toUnits, type Decimal } from './money.js';
import { UsageError } from './paths.js';
import { assertDate, assertMonth, today, type Lookup, type RawTx } from './views.js';

export interface ActionResult {
  /** `synced`: the server accepted the change. `pending`: saved locally, the sync is still in flight. */
  state: 'synced' | 'pending';
  id?: number;
  /** add_transfer: the two new rows (source leg, destination leg), so they can be edited or deleted. */
  transfer?: { sourceId: number; destinationId: number };
  /** delete: every transaction the delete removed (both sides of a transfer). */
  deleted?: number[];
  mutationIds: string[];
  /** Something the caller should tell the user about this write (e.g. spending in Income). */
  warning?: string;
}

const INCOME_SPENDING_WARNING =
  'This is money out in the Income category: it lowers income and Ready to Assign. That is right for a refund or reversal of income; for normal spending use a spending category.';

function resultOf(w: WriteResult): ActionResult {
  const first = w.answer.results?.[0];
  const id =
    typeof first === 'number'
      ? first
      : first && typeof first === 'object' && typeof (first as { id?: unknown }).id === 'number'
        ? (first as { id: number }).id
        : undefined;
  const legs = first as { sourceId?: unknown; destinationId?: unknown } | null | undefined;
  const transfer =
    legs &&
    typeof legs === 'object' &&
    Number.isInteger(Number(legs.sourceId)) &&
    Number.isInteger(Number(legs.destinationId)) &&
    legs.sourceId != null &&
    legs.destinationId != null
      ? { sourceId: Number(legs.sourceId), destinationId: Number(legs.destinationId) }
      : undefined;
  const deleted = Array.isArray(w.answer.deleted)
    ? w.answer.deleted.filter((x): x is number => Number.isInteger(x))
    : undefined;
  return {
    state: w.httpStatus === 202 ? 'pending' : 'synced',
    ...(id !== undefined ? { id } : {}),
    ...(transfer ? { transfer } : {}),
    ...(deleted ? { deleted } : {}),
    mutationIds: w.answer.mutationIds ?? [],
  };
}

export type Direction = 'outflow' | 'inflow';

/** A not-found answer from the worker for `what` (e.g. "transaction 12") as a plain usage error. */
async function orNotFound<T>(what: string, p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404 && e.body.error === 'not_found')
      throw new UsageError(`no ${what}`);
    throw e;
  }
}

export interface AddTransactionInput {
  account: string | number;
  amount: Decimal;
  direction?: Direction;
  payee?: string;
  category?: string | number;
  date?: string;
  memo?: string;
  cleared?: boolean;
}

export async function addTransaction(
  client: ApiClient,
  lookup: Lookup,
  i: AddTransactionInput
): Promise<ActionResult> {
  const account = await lookup.account(i.account);
  const category =
    i.category === undefined || i.category === '' ? undefined : await lookup.category(i.category);
  const dir = i.direction ?? 'outflow';
  const body: Record<string, unknown> = {
    accountId: account.ID,
    date: assertDate(i.date ?? today()),
    [dir]: toUnits(i.amount, account.Currency),
    payee: i.payee ?? '',
    memo: i.memo ?? '',
    ...(category ? { categoryId: category.id } : {}),
    ...(i.cleared !== undefined ? { cleared: i.cleared } : {}),
  };
  const r = resultOf(await client.write('POST', '/v1/transactions', body));
  return category?.group === 'Income' && dir === 'outflow'
    ? { ...r, warning: INCOME_SPENDING_WARNING }
    : r;
}

export interface UpdateTransactionInput {
  id: number;
  amount?: Decimal;
  direction?: Direction;
  payee?: string;
  category?: string | number;
  account?: string | number;
  date?: string;
  memo?: string;
  cleared?: boolean;
}

export async function updateTransaction(
  client: ApiClient,
  lookup: Lookup,
  i: UpdateTransactionInput
): Promise<ActionResult> {
  const body: Record<string, unknown> = {};
  if (i.memo !== undefined) body.memo = i.memo;
  if (i.payee !== undefined) body.payee = i.payee;
  if (i.date !== undefined) body.date = assertDate(i.date);
  if (i.category !== undefined) body.categoryId = (await lookup.category(i.category)).id;
  if (i.account !== undefined) body.accountId = (await lookup.account(i.account)).ID;
  if (i.amount !== undefined || i.direction !== undefined) {
    // amounts are the account's own: in the account it moves to, else the one it is in
    const cur = await orNotFound(
      `transaction ${i.id}`,
      client.get<RawTx>(`/v1/transactions/${i.id}`)
    );
    const currency =
      i.account !== undefined
        ? (await lookup.account(i.account)).Currency
        : await lookup.accountCurrency(cur.AccountID);
    const inflow = cur.InflowNative ?? cur.InflowConverted ?? 0;
    const outflow = cur.OutflowNative ?? cur.OutflowConverted ?? 0;
    const dir = i.direction ?? (inflow > outflow ? 'inflow' : 'outflow');
    const amount =
      i.amount === undefined ? Math.abs(inflow - outflow) : toUnits(i.amount, currency);
    body.outflow = dir === 'outflow' ? amount : 0;
    body.inflow = dir === 'inflow' ? amount : 0;
  }
  if (i.cleared !== undefined) body.cleared = i.cleared;
  if (Object.keys(body).length === 0) throw new UsageError('nothing to change');
  return resultOf(await client.write('PATCH', `/v1/transactions/${i.id}`, body));
}

/** The transaction `id` (its row as the worker reads it), or "no transaction <id>". */
export const getTransaction = (client: ApiClient, id: number): Promise<RawTx> =>
  orNotFound(`transaction ${id}`, client.get<RawTx>(`/v1/transactions/${id}`));

export async function deleteTransaction(client: ApiClient, id: number): Promise<ActionResult> {
  return resultOf(await client.write('DELETE', `/v1/transactions/${id}`));
}

export interface TransferInput {
  from: string | number;
  to: string | number;
  amount: Decimal;
  /** What arrives, in the destination account's currency (cross-currency); default = amount. */
  toAmount?: Decimal;
  date?: string;
  memo?: string;
  /** For a transfer to an off-budget account: the spending category of the outgoing leg. */
  category?: string | number;
}

export async function addTransfer(
  client: ApiClient,
  lookup: Lookup,
  i: TransferInput
): Promise<ActionResult> {
  const from = await lookup.account(i.from);
  const to = await lookup.account(i.to);
  if (from.ID === to.ID) throw new UsageError('from and to are the same account');
  if (from.Currency !== to.Currency && i.toAmount === undefined)
    throw new UsageError(
      `${from.Name} is ${from.Currency} and ${to.Name} is ${to.Currency}: give the amount received too`
    );
  const category = i.category === undefined ? undefined : await lookup.category(i.category);
  const date = assertDate(i.date ?? today());
  const memo = i.memo ?? '';
  const body = {
    source: {
      accountId: from.ID,
      date,
      outflow: toUnits(i.amount, from.Currency),
      memo,
      ...(category ? { categoryId: category.id } : {}),
    },
    destination: {
      accountId: to.ID,
      date,
      inflow: toUnits(i.toAmount ?? i.amount, to.Currency),
      memo,
    },
  };
  return resultOf(await client.write('POST', '/v1/transfers', body));
}

export interface AssignInput {
  month: string;
  category: string | number;
  /** The new assigned total for the month (not a delta). */
  amount: Decimal;
  allowOverAssign?: boolean;
  allowOverspend?: boolean;
}

export async function assign(
  client: ApiClient,
  lookup: Lookup,
  i: AssignInput
): Promise<ActionResult> {
  const cat = await lookup.category(i.category);
  const amount = toUnits(i.amount, await lookup.budgetCurrency());
  return resultOf(
    await client.write('PUT', `/v1/months/${assertMonth(i.month)}/categories/${cat.id}/assigned`, {
      amount,
      ...(i.allowOverAssign ? { allowOverAssign: true } : {}),
      ...(i.allowOverspend ? { allowOverspend: true } : {}),
    })
  );
}

const RTA_NAMES = new Set(['rta', 'ready to assign', 'ready-to-assign', 'tbb']);

export interface MoveInput {
  month: string;
  from: string | number;
  to: string | number;
  amount: Decimal;
  allowOverAssign?: boolean;
  allowOverspend?: boolean;
}

export async function move(client: ApiClient, lookup: Lookup, i: MoveInput): Promise<ActionResult> {
  const side = async (v: string | number): Promise<number | 'rta'> =>
    typeof v === 'string' && RTA_NAMES.has(v.trim().toLowerCase())
      ? 'rta'
      : (await lookup.category(v)).id;
  const from = await side(i.from);
  const to = await side(i.to);
  if (from === to) throw new UsageError('from and to are the same');
  const amount = toUnits(i.amount, await lookup.budgetCurrency());
  try {
    return resultOf(
      await client.write('POST', `/v1/months/${assertMonth(i.month)}/move`, {
        from,
        to,
        amount,
        ...(i.allowOverAssign ? { allowOverAssign: true } : {}),
        ...(i.allowOverspend ? { allowOverspend: true } : {}),
      })
    );
  } catch (e) {
    if (
      e instanceof ApiError &&
      e.status === 422 &&
      e.body.field === 'amount' &&
      from !== 'rta' &&
      typeof e.body.message !== 'string'
    )
      throw new UsageError('the amount is more than the source category has available');
    throw e;
  }
}
