// Filters of GET /v1/transactions and the candidate-duplicate scan of GET /v1/transactions/duplicates.
// Both run in memory over the budget's rows (getAllTransactionsDetailed): one pass, no SQL of their own.

import { getCurrencyScale, type Services } from '@budgero/core/browser';
import { json, type Result } from './result.js';

type Row = ReturnType<Services['transactions']['getAllTransactionsDetailed']>[number];

export const bad = (field: string, message = `invalid argument: ${field}`): Result =>
  json(422, { error: 'schema', field, message });

export const QUERY_MAX = 200;
const UNITS = /^\d{1,16}$/;
const DECIMAL = /^(\d{1,15})(?:\.(\d{1,8}))?$/;
/** Decimal amounts are compared as integers at 1e8 per unit (the finest scale, crypto's). */
const NANO = 100_000_000n;

/** The row's own amount in its account's storage units (milliunits for fiat, 1e8 per unit for crypto), signed. */
export const nativeNet = (t: Row): number =>
  Number(t.InflowNative ?? t.InflowConverted ?? 0) -
  Number(t.OutflowNative ?? t.OutflowConverted ?? 0);

/** What clients show as the payee of a transfer row without one. */
const transferLabel = (name: string | null | undefined) => (name ? `Transfer: ${name}` : '');

type Bound = (t: Row, size: number) => boolean;

export interface TxFilter {
  matches(t: Row): boolean;
}

/**
 * Parses the filter query parameters (all but paging): a filter, or the 422 for the first bad one.
 * `payee` and the date/id checks keep their old behaviour; `query`, the amounts, `direction` and `status`
 * are new (see docs/api.md).
 */
export function parseTxFilter(
  s: Services,
  budgetId: number,
  q: URLSearchParams
): TxFilter | Result {
  const ID = /^[1-9]\d{0,15}$/;
  const num = (k: string) => (q.has(k) ? (ID.test(q.get(k)!) ? Number(q.get(k)) : NaN) : undefined);
  const account = num('account');
  const category = num('category');
  for (const [k, v] of [
    ['account', account],
    ['category', category],
  ] as const)
    if (Number.isNaN(v)) return bad(k);
  const range = parseRange(q);
  if ('status' in range) return range;
  const { since, until } = range;

  // status, and the older cleared=true|false (reconciled counts as cleared)
  const cleared = q.get('cleared');
  if (cleared !== null && cleared !== 'true' && cleared !== 'false') return bad('cleared');
  const status = q.get('status');
  if (status !== null && !['uncleared', 'cleared', 'reconciled'].includes(status))
    return bad('status', 'status must be uncleared, cleared or reconciled');
  if (status !== null && cleared !== null && (status === 'uncleared') === (cleared === 'true'))
    return bad('status', `status=${status} contradicts cleared=${cleared}: send one of them`);
  const statusOf = (t: Row) => (t.Reconciled ? 'reconciled' : t.Cleared ? 'cleared' : 'uncleared');

  // payee: case-insensitive part of the payee, or of what a transfer row without one shows
  const payee = q.get('payee')?.trim().toLowerCase() || null;
  const shownPayee = (t: Row) =>
    [t.Payee ?? '', transferLabel(t.TransferAccountName)].join('\n').toLowerCase();

  const rawQuery = q.get('query');
  const trimmed = rawQuery?.trim() ?? '';
  if (trimmed.length > QUERY_MAX)
    return bad('query', `query is longer than ${QUERY_MAX} characters`);
  const words = trimmed ? trimmed.toLowerCase().split(/\s+/) : [];
  let haystack: ((t: Row) => string) | undefined;
  if (words.length) haystack = searchText(s, budgetId);

  const amounts = parseAmounts(s, budgetId, q);
  if ('status' in amounts) return amounts;
  const direction = q.get('direction');
  if (direction !== null && direction !== 'inflow' && direction !== 'outflow')
    return bad('direction', 'direction must be inflow or outflow');

  return {
    matches: (t) => {
      if (t.IsProjected) return false;
      if (account !== undefined && t.AccountID !== account) return false;
      if (category !== undefined && t.CategoryID !== category) return false;
      if (since !== null && t.Date < since) return false;
      if (until !== null && t.Date > until) return false;
      if (cleared !== null && Boolean(t.Cleared || t.Reconciled) !== (cleared === 'true'))
        return false;
      if (status !== null && statusOf(t) !== status) return false;
      if (payee !== null && !shownPayee(t).includes(payee)) return false;
      const net = nativeNet(t);
      if (direction === 'inflow' && !(net > 0)) return false;
      if (direction === 'outflow' && !(net < 0)) return false;
      if (!amounts.test(t, Math.abs(net))) return false;
      if (haystack) {
        const text = haystack(t);
        if (!words.every((w) => text.includes(w))) return false;
      }
      return true;
    },
  };
}

/** since/until: real calendar days, since ≤ until. */
export function parseRange(
  q: URLSearchParams
): { since: string | null; until: string | null } | Result {
  const since = q.get('since');
  const until = q.get('until');
  if (since !== null && !isDay(since))
    return bad('since', `invalid date "${since}": use a real day as YYYY-MM-DD`);
  if (until !== null && !isDay(until))
    return bad('until', `invalid date "${until}": use a real day as YYYY-MM-DD`);
  if (since !== null && until !== null && since > until)
    return bad('until', `until (${until}) is before since (${since})`);
  return { since, until };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day as YYYY-MM-DD (2026-02-31 is not one). */
export const isDay = (v: string) => {
  if (!ISO_DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/**
 * amount / minAmount / maxAmount: the size of the row's own amount (|inflow − outflow| in its account currency).
 * `amountFormat=units` (default): integers in the account's storage units (milliunits; 1e8 per unit for crypto).
 * `amountFormat=decimal`: decimal numbers in each row's own currency (12.5, 0.0015), converted per row, so one
 * filter works across accounts with different currencies.
 */
function parseAmounts(s: Services, budgetId: number, q: URLSearchParams): { test: Bound } | Result {
  const format = q.get('amountFormat') ?? 'units';
  if (format !== 'units' && format !== 'decimal')
    return bad('amountFormat', 'amountFormat must be units or decimal');
  const parsed: Partial<Record<'amount' | 'minAmount' | 'maxAmount', bigint>> = {};
  for (const k of ['amount', 'minAmount', 'maxAmount'] as const) {
    const v = q.get(k);
    if (v === null) continue;
    if (format === 'units') {
      if (!UNITS.test(v) || !Number.isSafeInteger(Number(v)))
        return bad(k, `${k} must be a whole number of storage units (milliunits), 0 or more`);
      parsed[k] = BigInt(v);
    } else {
      const m = DECIMAL.exec(v);
      if (!m)
        return bad(k, `${k} must be a decimal number like 12.5 (at most 8 decimals, no sign)`);
      parsed[k] = BigInt(m[1]!) * NANO + BigInt((m[2] ?? '').padEnd(8, '0'));
    }
  }
  if (
    parsed.minAmount !== undefined &&
    parsed.maxAmount !== undefined &&
    parsed.minAmount > parsed.maxAmount
  )
    return bad('maxAmount', 'maxAmount is less than minAmount');
  const { amount, minAmount, maxAmount } = parsed;
  if (amount === undefined && minAmount === undefined && maxAmount === undefined)
    return { test: () => true };
  // decimal: compare at 1e8 per unit, the row scaled from its account currency's storage units
  let factorOf = (_t: Row) => 1n;
  if (format === 'decimal') {
    const currency = new Map(
      s.accounts.listAccounts(budgetId).map((a) => [a.ID, a.Currency] as const)
    );
    const factors = new Map<number | undefined, bigint>();
    factorOf = (t) => {
      let f = factors.get(t.AccountID);
      if (f === undefined) {
        f = NANO / BigInt(getCurrencyScale(currency.get(t.AccountID ?? -1) || 'USD'));
        factors.set(t.AccountID, f);
      }
      return f;
    };
  }
  return {
    test: (t, size) => {
      const v = BigInt(size) * factorOf(t);
      return (
        (amount === undefined || v === amount) &&
        (minAmount === undefined || v >= minAmount) &&
        (maxAmount === undefined || v <= maxAmount)
      );
    },
  };
}

/**
 * What `query` searches, per row, lower-cased: payee, memo, the transfer label ("Transfer: <account>"), category,
 * account, label, each split line's payee, memo, category and transfer label, and the row's import references
 * (see ImportDuplicateService.searchReferences). Fields are joined by newlines so a word never spans two.
 */
function searchText(s: Services, budgetId: number): (t: Row) => string {
  const refs =
    s.importHistory?.duplicates.searchReferences(budgetId) ?? new Map<number, string[]>();
  const accountName = new Map(
    s.accounts.listAccounts(budgetId).map((a) => [a.ID, a.Name] as const)
  );
  return (t) => {
    const parts: (string | null | undefined)[] = [
      t.Payee,
      t.Memo,
      transferLabel(t.TransferAccountName),
      t.Category,
      t.Account,
      t.Label,
    ];
    if (t.Category === 'Split')
      for (const l of s.splits.getSplits(t.ID))
        parts.push(
          l.Payee,
          l.Memo,
          l.CategoryName,
          l.TransferAccountID ? transferLabel(accountName.get(l.TransferAccountID)) : ''
        );
    parts.push(...(refs.get(t.ID) ?? []));
    return parts.filter(Boolean).join('\n').toLowerCase();
  };
}

// ---- candidate duplicates -------------------------------------------------------------------------

export const DUPLICATE_DAYS_DEFAULT = 3;
export const DUPLICATE_DAYS_MAX = 14;

const dayNumber = (date: string) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

/**
 * Candidate duplicates among `rows`: same account, same signed amount (the account's own, not 0), dates chained
 * within `days` of each other. Projected rows and split mirrors (`split_transfer_…`, which stand for split lines)
 * are left out, and two rows that share a TransferID (the legs or mirrors of one transfer) never pair up.
 * Groups come newest first; rows in a group oldest first.
 */
export function duplicateGroups(rows: Row[], days: number): Row[][] {
  const buckets = new Map<string, Row[]>();
  for (const t of rows) {
    if (t.IsProjected) continue;
    if (t.TransferID?.startsWith('split_transfer_')) continue;
    const net = nativeNet(t);
    if (net === 0) continue;
    const key = `${t.AccountID}:${net}`;
    const list = buckets.get(key);
    if (list) list.push(t);
    else buckets.set(key, [t]);
  }
  const groups: Row[][] = [];
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    // one row per transfer: legs of one transfer in the same account are one money movement
    const seen = new Set<string>();
    const rowsOnce = list
      .filter((t) => {
        if (!t.TransferID) return true;
        if (seen.has(t.TransferID)) return false;
        seen.add(t.TransferID);
        return true;
      })
      .sort((a, b) => (a.Date < b.Date ? -1 : a.Date > b.Date ? 1 : a.ID - b.ID));
    let group: Row[] = [];
    for (const t of rowsOnce) {
      const last = group[group.length - 1];
      if (last && dayNumber(t.Date) - dayNumber(last.Date) > days) {
        if (group.length > 1) groups.push(group);
        group = [];
      }
      group.push(t);
    }
    if (group.length > 1) groups.push(group);
  }
  const newest = (g: Row[]) => g[g.length - 1]!;
  return groups.sort((a, b) => {
    const x = newest(a);
    const y = newest(b);
    return x.Date < y.Date ? 1 : x.Date > y.Date ? -1 : y.ID - x.ID;
  });
}
