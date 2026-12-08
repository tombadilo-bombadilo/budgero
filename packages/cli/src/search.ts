// Transaction reads shared by `budgero tx list` / `tx duplicates` and the MCP tools list_transactions /
// find_duplicates: search and filters in, TransactionViews out. Amount filters arrive as Decimals: with an account
// they become that account's storage units (and must fit its currency); without one they go to the worker as
// decimals (amountFormat=decimal), which reads them in each row's own currency.

import type { ApiClient } from './api.js';
import { decimalText, toUnits, type Decimal } from './money.js';
import { UsageError } from './paths.js';
import { assertRange, type Lookup, type RawTx, type TransactionView } from './views.js';

export const STATUSES = ['uncleared', 'cleared', 'reconciled'] as const;
export type TxStatus = (typeof STATUSES)[number];
export const QUERY_MAX = 200;
export const DUPLICATE_DAYS_DEFAULT = 3;
export const DUPLICATE_DAYS_MAX = 14;

export interface TxListInput {
  since?: string;
  until?: string;
  account?: string | number;
  category?: string | number;
  payee?: string;
  query?: string;
  /** Exact size of the amount (no sign). */
  amount?: Decimal;
  min?: Decimal;
  max?: Decimal;
  direction?: 'inflow' | 'outflow';
  status?: TxStatus;
  limit: number;
  offset: number;
}

export interface TxPage {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  transactions: TransactionView[];
}

const num = (d: Decimal) => Number(decimalText(d));

/** The worker's query for the amount filters: account units when the account is known, else decimals. */
export function amountQuery(
  f: Pick<TxListInput, 'amount' | 'min' | 'max'>,
  currency: string | null | undefined,
  accountKnown: boolean
): Record<string, string | undefined> {
  if (f.min && f.max && num(f.min) > num(f.max))
    throw new UsageError(
      `the minimum (${decimalText(f.min)}) is more than the maximum (${decimalText(f.max)})`
    );
  const out: Record<string, string | undefined> = {};
  const pairs = [
    ['amount', f.amount],
    ['minAmount', f.min],
    ['maxAmount', f.max],
  ] as const;
  if (!pairs.some(([, d]) => d)) return out;
  if (!accountKnown) out.amountFormat = 'decimal';
  for (const [k, d] of pairs)
    if (d) out[k] = accountKnown ? String(toUnits(d, currency)) : decimalText(d);
  return out;
}

export function checkQuery(query: string | undefined): string | undefined {
  const q = query?.trim();
  if (!q) return undefined;
  if (q.length > QUERY_MAX)
    throw new UsageError(`the search text is longer than ${QUERY_MAX} characters`);
  return q;
}

export function checkStatus(status: string | undefined): TxStatus | undefined {
  if (status === undefined) return undefined;
  if (!(STATUSES as readonly string[]).includes(status))
    throw new UsageError(`invalid status "${status}" (use ${STATUSES.join(', ')})`);
  return status as TxStatus;
}

export async function listTransactions(
  client: ApiClient,
  lookup: Lookup,
  f: TxListInput
): Promise<TxPage> {
  assertRange(f.since, f.until);
  const query = checkQuery(f.query);
  const status = checkStatus(f.status);
  const account = f.account === undefined ? undefined : await lookup.account(f.account);
  const amounts = amountQuery(f, account?.Currency, account !== undefined);
  const { data, page } = await client.getPage<RawTx[]>('/v1/transactions', {
    since: f.since,
    until: f.until,
    account: account?.ID,
    category: f.category === undefined ? undefined : (await lookup.category(f.category)).id,
    payee: f.payee,
    query,
    ...amounts,
    direction: f.direction,
    status,
    limit: f.limit,
    offset: f.offset,
  });
  return {
    total: page?.total ?? data.length,
    limit: page?.limit ?? f.limit,
    offset: page?.offset ?? f.offset,
    hasMore: page?.hasMore ?? false,
    transactions: await lookup.txViews(data),
  };
}

export interface DuplicatesInput {
  account?: string | number;
  since?: string;
  until?: string;
  days?: number;
  limit: number;
  offset: number;
}

export interface DuplicateGroup {
  accountId: number | null;
  account: string | null;
  /** Signed, in the account's currency: negative = money out. */
  amount: number;
  transactions: TransactionView[];
}

interface RawGroup {
  accountId: number | null;
  account: string | null;
  amount: number;
  transactions: RawTx[];
}

export function checkDays(days: number | undefined): number {
  const d = days ?? DUPLICATE_DAYS_DEFAULT;
  if (!Number.isInteger(d) || d < 0 || d > DUPLICATE_DAYS_MAX)
    throw new UsageError(`days must be a whole number from 0 to ${DUPLICATE_DAYS_MAX}`);
  return d;
}

export async function findDuplicates(
  client: ApiClient,
  lookup: Lookup,
  f: DuplicatesInput
): Promise<{
  days: number;
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  groups: DuplicateGroup[];
}> {
  assertRange(f.since, f.until);
  const days = checkDays(f.days);
  const account = f.account === undefined ? undefined : await lookup.account(f.account);
  const { data, page } = await client.getPage<RawGroup[]>('/v1/transactions/duplicates', {
    days,
    account: account?.ID,
    since: f.since,
    until: f.until,
    limit: f.limit,
    offset: f.offset,
  });
  const groups: DuplicateGroup[] = [];
  for (const g of data) {
    const transactions = await lookup.txViews(g.transactions);
    groups.push({
      accountId: g.accountId,
      account: g.account,
      amount: transactions[0]?.amount ?? 0,
      transactions,
    });
  }
  return {
    days,
    total: page?.total ?? groups.length,
    limit: page?.limit ?? f.limit,
    offset: page?.offset ?? f.offset,
    hasMore: page?.hasMore ?? false,
    groups,
  };
}
