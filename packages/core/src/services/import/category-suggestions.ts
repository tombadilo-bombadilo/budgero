import type { PayeeCategoryHistoryRow } from '../transactions/types.js';
import { normalizePayeeName } from '../transactions/payee-name.js';

/** What a file row offers to find its category by. Amounts in the account's currency. */
export interface CategorySuggestionInput {
  payee: string;
  accountId: number;
  currency: string;
  /** YYYY-MM-DD */
  date: string;
  inflow: number;
  outflow: number;
}

export interface CategorySuggestion {
  categoryId: number;
  categoryName: string;
}

export type CategorySuggester = (row: CategorySuggestionInput) => CategorySuggestion | null;

/** Share of the (time-weighted) past transactions the winning category must hold. */
const CONFIDENT_SHARE = 0.75;
/** Amounts this close (relative to the larger one) count as similar. */
const SIMILAR_AMOUNT = 0.2;
/** A past transaction this many days away from the row counts half. */
const HALF_LIFE_DAYS = 90;
/** Fewer transactions than this don't outweigh the payee's wider history. */
const MIN_EVIDENCE = 2;

/** Only the past entries nearest in time are read, so a payee used daily for years stays cheap. */
const MAX_ENTRIES = 200;
/** Older history than this weighs next to nothing (see categoryHistorySince). */
const HISTORY_YEARS = 3;

/** Categories the app files into by itself: never suggested, and no sign of a choice. */
const IGNORED_CATEGORIES = new Set(['uncategorized', 'transfers']);
const IGNORED_GROUPS = new Set([
  'uncategorized',
  'transfers',
  'credit card payments',
  // Where the app moves categories the user hides.
  'hidden categories',
]);
/** The fallback for money coming in; counts as history but is never a suggestion. */
const INCOME_CATEGORY = 'income';

interface PastEntry {
  accountId: number;
  currency: string;
  categoryId: number;
  categoryName: string;
  amount: number;
  count: number;
  day: number;
}

const lower = (value: string) => value.trim().toLowerCase();
const dayOf = (date: string) => Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 86_400_000;
const keyOf = (name: string, inflow: boolean, accountId?: number) =>
  `${inflow ? '+' : '-'}${accountId ?? ''}|${name}`;

/** From when on a file's rows need history: a few years before the earliest one. */
export function categoryHistorySince(dates: string[]): string | undefined {
  let first: string | undefined;
  for (const date of dates) {
    if (Number.isFinite(dayOf(date)) && (first === undefined || date < first)) first = date;
  }
  if (first === undefined) return undefined;
  const year = String(Math.max(0, Number(first.slice(0, 4)) - HISTORY_YEARS)).padStart(4, '0');
  return `${year}${first.slice(4, 10)}`;
}

/** The MAX_ENTRIES entries closest to `day`; `entries` are in day order. */
function nearest(entries: PastEntry[], day: number): PastEntry[] {
  if (entries.length <= MAX_ENTRIES) return entries;
  let low = 0;
  let high = entries.length - MAX_ENTRIES;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (day - entries[mid].day > entries[mid + MAX_ENTRIES].day - day) low = mid + 1;
    else high = mid;
  }
  return entries.slice(low, low + MAX_ENTRIES);
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

interface Tally {
  count: number;
  shares: Map<number, number>;
  /** Highest share; ties go to the most recent, then the lowest id. */
  winner: PastEntry;
}

function tally(entries: PastEntry[], day: number): Tally | null {
  let count = 0;
  let total = 0;
  const weights = new Map<number, number>();
  const newest = new Map<number, PastEntry>();
  for (const entry of entries) {
    const weight = entry.count * 0.5 ** (Math.abs(day - entry.day) / HALF_LIFE_DAYS);
    count += entry.count;
    total += weight;
    weights.set(entry.categoryId, (weights.get(entry.categoryId) ?? 0) + weight);
    const last = newest.get(entry.categoryId);
    if (!last || entry.day > last.day) newest.set(entry.categoryId, entry);
  }
  // Total is 0 when everything is centuries away (a typo in the date column).
  if (!(total > 0)) return null;
  const [winner] = [...newest.values()].sort(
    (a, b) =>
      weights.get(b.categoryId)! - weights.get(a.categoryId)! ||
      b.day - a.day ||
      a.categoryId - b.categoryId
  );
  return {
    count,
    shares: new Map([...weights].map(([id, weight]) => [id, weight / total])),
    winner,
  };
}

/**
 * From the closest evidence to the widest: same amount, similar amount, any
 * amount. The first confident one wins, unless closer evidence speaks against it.
 */
function decide(entries: PastEntry[], row: CategorySuggestionInput, day: number): PastEntry | null {
  const amount = Math.max(row.inflow, row.outflow);
  const comparable = entries.filter((entry) => entry.currency === row.currency);
  const similar = comparable.filter(
    (entry) => Math.abs(entry.amount - amount) <= SIMILAR_AMOUNT * Math.max(entry.amount, amount)
  );
  const exact = similar.filter((entry) => entry.amount === amount);
  const closer: Tally[] = [];
  for (const [tier, min] of [
    [exact, MIN_EVIDENCE],
    [similar, MIN_EVIDENCE],
    [entries, 1],
  ] as const) {
    const result = tally(tier, day);
    if (!result || result.count < min) continue;
    const id = result.winner.categoryId;
    if (result.shares.get(id)! >= CONFIDENT_SHARE) {
      return closer.every((other) => (other.shares.get(id) ?? 0) >= 0.5) ? result.winner : null;
    }
    closer.push(result);
  }
  return null;
}

/**
 * Suggests a category for file rows from the budget's own past transactions
 * (PayeeService.getPayeeCategoryHistory). Deterministic and local.
 *
 * - Payee: the same name first; only when it was never used, names that differ
 *   just by a trailing id (see normalizePayeeName).
 * - Direction: money in and money out are separate histories.
 * - Account: what the payee was filed under in the row's account decides. With
 *   a single transaction there, the other accounts have to agree with it.
 * - Amount: transactions of the same, then a similar amount go first.
 * - Recency and frequency: every transaction counts, less the further away.
 *
 * Null when the payee is new, the history is mixed, or it points at a category
 * the app manages itself.
 */
export function createCategorySuggester(history: PayeeCategoryHistoryRow[]): CategorySuggester {
  const exactNames = new Map<string, PastEntry[]>();
  const looseNames = new Map<string, PastEntry[]>();
  const keys = new Map<string, { exact: string; loose: string }>();
  const keysOf = (payee: string) => {
    let found = keys.get(payee);
    if (!found) {
      found = {
        exact: normalizePayeeName(payee, { keepCodes: true }),
        loose: normalizePayeeName(payee),
      };
      keys.set(payee, found);
    }
    return found;
  };

  for (const row of history) {
    if (IGNORED_CATEGORIES.has(lower(row.CategoryName))) continue;
    if (IGNORED_GROUPS.has(lower(row.CategoryGroupName))) continue;
    const { exact, loose } = keysOf(row.Payee);
    const day = dayOf(row.LastDate);
    if (!exact || !Number.isFinite(day)) continue;
    const inflow = row.Inflow > row.Outflow;
    const entry: PastEntry = {
      accountId: row.AccountID,
      currency: row.Currency,
      categoryId: row.CategoryID,
      categoryName: row.CategoryName,
      amount: Math.abs(row.Inflow - row.Outflow),
      count: row.Count,
      day,
    };
    for (const accountId of [undefined, row.AccountID]) {
      push(exactNames, keyOf(exact, inflow, accountId), entry);
      push(looseNames, keyOf(loose, inflow, accountId), entry);
    }
  }
  for (const names of [exactNames, looseNames]) {
    for (const entries of names.values()) {
      entries.sort((a, b) => a.day - b.day || a.categoryId - b.categoryId || a.amount - b.amount);
    }
  }

  return (row) => {
    const { exact, loose } = keysOf(row.payee);
    const day = dayOf(row.date);
    if (!exact || !Number.isFinite(day)) return null;
    const inflow = row.inflow > row.outflow;
    const names = exactNames.has(keyOf(exact, inflow)) ? exactNames : looseNames;
    const name = names === exactNames ? exact : loose;
    const here = nearest(names.get(keyOf(name, inflow, row.accountId)) ?? [], day);
    const hereCount = here.reduce((sum, entry) => sum + entry.count, 0);
    const entries =
      hereCount >= MIN_EVIDENCE ? here : nearest(names.get(keyOf(name, inflow)) ?? [], day);
    const winner = decide(entries, row, day);
    if (!winner || lower(winner.categoryName) === INCOME_CATEGORY) return null;
    if (hereCount === 1 && here[0].categoryId !== winner.categoryId) return null;
    return { categoryId: winner.categoryId, categoryName: winner.categoryName };
  };
}
