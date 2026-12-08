// Projections of the headless read routes (core's PascalCase rows, milliunit amounts) into the shapes
// the CLI's --json output and the MCP tools return: camelCase, decimal amounts.

import type { ApiClient } from './api.js';
import { toDecimal } from './money.js';
import { CliError, UsageError } from './paths.js';

export interface RawAccount {
  ID: number;
  Name: string;
  Currency: string;
  Type: string;
  BalanceNative: number;
  BalanceConverted?: number;
  /** Net of future-dated rows inside BalanceNative (the app shows the balance without them). */
  FutureImpactNative?: number;
  UnclearedNative?: number;
  OnBudget: boolean;
  Archived?: boolean;
  Deleted?: boolean;
  Position?: number;
}
export interface RawGroup {
  ID: number;
  Name: string;
  Position: number;
}
export interface RawCategory {
  ID: number;
  Name: string;
  CategoryGroupID: number;
  Position: number;
}
export interface RawTx {
  ID: number;
  Date: string;
  CategoryID: number;
  Category: string;
  Memo: string;
  Payee?: string;
  Reconciled: boolean;
  Cleared?: boolean;
  InflowConverted: number;
  OutflowConverted: number;
  InflowNative?: number;
  OutflowNative?: number;
  AccountID?: number;
  Account?: string;
  TransferAccountName?: string | null;
  TransferID?: string;
  splits?: {
    categoryId: number | null;
    category: string | null;
    outflow: number;
    inflow: number;
    memo: string;
    payee: string;
  }[];
}
export interface RawMonthRow {
  Category: string;
  CategoryID: number;
  CategoryGroup: string;
  CategoryGroupID: number;
  Assigned: number;
  Activity: number;
  Available: number;
}
export interface RawMonth {
  month: string;
  categories: RawMonthRow[];
  readyToAssign: {
    readyToAssign: number;
    income: number;
    assignments: number;
    mode: string;
    [k: string]: unknown;
  };
}

export interface AccountView {
  id: number;
  name: string;
  type: string;
  currency: string;
  onBudget: boolean;
  closed: boolean;
  /** As of today, as the app shows it: future-dated transactions are left out. */
  balance: number;
  /** Cleared transactions only (any date), as the app's Cleared figure. */
  clearedBalance: number;
  /** Also counting future-dated (scheduled) transactions. */
  balanceIncludingFuture: number;
}
/** The app's account figures (useAccountMetrics.ts, AccountsList.tsx realizedBalance). */
export const accountView = (a: RawAccount): AccountView => ({
  id: a.ID,
  name: a.Name,
  type: a.Type,
  currency: a.Currency,
  onBudget: Boolean(a.OnBudget),
  closed: Boolean(a.Archived),
  balance: toDecimal((a.BalanceNative ?? 0) - (a.FutureImpactNative ?? 0), a.Currency),
  clearedBalance: toDecimal((a.BalanceNative ?? 0) - (a.UnclearedNative ?? 0), a.Currency),
  balanceIncludingFuture: toDecimal(a.BalanceNative ?? 0, a.Currency),
});

export interface CategoryView {
  id: number;
  name: string;
  groupId: number;
  group: string;
}

export interface TransactionView {
  id: number;
  date: string;
  accountId: number | null;
  account: string | null;
  /** The payee; a transfer row without one shows `Transfer: <other account>`; null when there is none. */
  payee: string | null;
  categoryId: number | null;
  category: string | null;
  memo: string;
  /** Signed, in the account's currency: negative = money out. */
  amount: number;
  cleared: boolean;
  reconciled: boolean;
  transferAccount: string | null;
  splits?: {
    categoryId: number | null;
    category: string | null;
    amount: number;
    memo: string;
    payee: string;
  }[];
}
/** `currency`: the account's (its native amounts' scale); `budgetCurrency`: split lines (budget amounts). */
export function txView(
  t: RawTx,
  currency?: string | null,
  budgetCurrency?: string | null
): TransactionView {
  const inflow = t.InflowNative ?? t.InflowConverted ?? 0;
  const outflow = t.OutflowNative ?? t.OutflowConverted ?? 0;
  return {
    id: t.ID,
    date: t.Date,
    accountId: t.AccountID ?? null,
    account: t.Account ?? null,
    payee: t.Payee || (t.TransferAccountName ? `Transfer: ${t.TransferAccountName}` : null),
    categoryId: t.CategoryID || null,
    category: t.Category || null,
    memo: t.Memo ?? '',
    amount: toDecimal(inflow - outflow, currency),
    cleared: Boolean(t.Cleared || t.Reconciled),
    reconciled: Boolean(t.Reconciled),
    transferAccount: t.TransferAccountName ?? null,
    ...(t.splits
      ? {
          splits: t.splits.map((s) => ({
            categoryId: s.categoryId,
            category: s.category,
            amount: toDecimal((s.inflow ?? 0) - (s.outflow ?? 0), budgetCurrency),
            memo: s.memo ?? '',
            payee: s.payee ?? '',
          })),
        }
      : {}),
  };
}

export type RtaMode = 'cumulative' | 'monthly';

/** The budget's Ready to Assign setting, in one line (the app's help popover, ReadyToAssignHelpPopover.tsx). */
export function rtaExplanation(mode: RtaMode, month: string): string {
  return mode === 'monthly'
    ? `Monthly mode (YNAB-style): Ready to Assign for ${month} counts income and assignments through ${month}, subtracts last month's cash overspending, and holds back money already assigned in later months (never below zero), so each month has its own figure.`
    : 'Cumulative mode (the default): income and assignments add up across all time up to today, so Ready to Assign is the same in every month and the month does not change it. Overspending stays in its category as a negative available and carries into later months until money is moved in.';
}

export interface RtaView {
  mode: RtaMode;
  explanation: string;
  readyToAssign: number;
  /** The lines that add up to readyToAssign, signed as they count (spent or assigned money is negative). */
  breakdown: { label: string; amount: number }[];
}

/** The app's Ready to Assign math for one month, labelled as the app labels it in each mode. */
export function rtaView(m: RawMonth, currency?: string | null): RtaView {
  const b = (m.readyToAssign ?? {}) as Record<string, unknown>;
  const mode: RtaMode = b.mode === 'monthly' ? 'monthly' : 'cumulative';
  const monthly = mode === 'monthly';
  const num = (k: string) => (typeof b[k] === 'number' ? (b[k] as number) : 0);
  const lines: [string, number, boolean][] = [
    [monthly ? 'Income through this month' : 'Income (all time, up to today)', num('income'), true],
    [
      monthly ? 'Assigned through this month' : 'Assigned to categories (all months)',
      -num('assignments'),
      true,
    ],
    ['Transfers off budget', -num('offBudgetTransfers'), false],
    ['Transfers onto budget', num('inBudgetTransfers'), false],
    ['Inflow from debt accounts', num('debtInflows'), false],
    ['Currency rate changes', num('revaluations'), false],
    ["Last month's overspending", -num('priorCashOverspend'), false],
    // monthly mode: money already assigned in later months, held back here (never below zero), as YNAB shows it
    ['Assigned in future months', -num('futureAssignments'), false],
  ];
  return {
    mode,
    explanation: rtaExplanation(mode, m.month),
    readyToAssign: toDecimal(num('readyToAssign'), currency),
    breakdown: lines
      .filter(([, v, always]) => always || v !== 0)
      .map(([label, v]) => ({ label, amount: toDecimal(v, currency) })),
  };
}

export interface MonthView {
  month: string;
  readyToAssign: number;
  mode: RtaMode;
  explanation: string;
  groups: {
    id: number;
    name: string;
    assigned: number;
    activity: number;
    available: number;
    categories: {
      id: number;
      name: string;
      assigned: number;
      activity: number;
      available: number;
    }[];
  }[];
}
export function monthView(m: RawMonth, currency?: string | null): MonthView {
  const toDecimalIn = (v: number | null | undefined) => toDecimal(v, currency);
  const groups = new Map<number, MonthView['groups'][number]>();
  for (const r of m.categories) {
    let g = groups.get(r.CategoryGroupID);
    if (!g) {
      g = {
        id: r.CategoryGroupID,
        name: r.CategoryGroup,
        assigned: 0,
        activity: 0,
        available: 0,
        categories: [],
      };
      groups.set(r.CategoryGroupID, g);
    }
    g.categories.push({
      id: r.CategoryID,
      name: r.Category,
      assigned: toDecimalIn(r.Assigned),
      activity: toDecimalIn(r.Activity),
      available: toDecimalIn(r.Available),
    });
    g.assigned += r.Assigned ?? 0;
    g.activity += r.Activity ?? 0;
    g.available += r.Available ?? 0;
  }
  const rta = rtaView(m, currency);
  return {
    month: m.month,
    readyToAssign: rta.readyToAssign,
    mode: rta.mode,
    explanation: rta.explanation,
    groups: [...groups.values()].map((g) => ({
      ...g,
      assigned: toDecimalIn(g.assigned),
      activity: toDecimalIn(g.activity),
      available: toDecimalIn(g.available),
    })),
  };
}

// ---- name → id ----------------------------------------------------------------------------------

/** Exact (case-insensitive) name, else a unique prefix; numbers are ids. */
export function pick<T extends { id: number; label: string; alt?: string }>(
  kind: string,
  items: T[],
  query: string | number
): T {
  if (typeof query === 'number' || /^\d+$/.test(String(query).trim())) {
    const id = Number(query);
    const hit = items.find((i) => i.id === id);
    if (hit) return hit;
    throw new UsageError(`no ${kind} with id ${id}`);
  }
  const q = String(query).trim().toLowerCase();
  const exact = items.filter((i) => i.label.toLowerCase() === q || i.alt?.toLowerCase() === q);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1)
    throw new UsageError(
      `more than one ${kind} is named "${query}": use the id (${exact.map((e) => `${e.alt ?? e.label}=${e.id}`).join(', ')})`
    );
  const prefix = items.filter((i) => i.label.toLowerCase().startsWith(q));
  if (prefix.length === 1) return prefix[0]!;
  if (prefix.length > 1)
    throw new UsageError(
      `"${query}" matches several: ${prefix.map((e) => e.alt ?? e.label).join(', ')}`
    );
  throw new UsageError(`no ${kind} named "${query}"`);
}

export class Lookup {
  private accounts?: RawAccount[];

  private groups?: RawGroup[];

  private categories?: RawCategory[];

  constructor(private readonly client: ApiClient) {}

  async listAccounts(): Promise<RawAccount[]> {
    this.accounts ??= (await this.client.get<RawAccount[]>('/v1/accounts')).filter(
      (a) => !a.Deleted
    );
    return this.accounts;
  }

  async listCategories(): Promise<CategoryView[]> {
    this.groups ??= await this.client.get<RawGroup[]>('/v1/category-groups');
    this.categories ??= await this.client.get<RawCategory[]>('/v1/categories');
    const groupName = new Map(this.groups.map((g) => [g.ID, g.Name]));
    const groupPos = new Map(this.groups.map((g) => [g.ID, g.Position]));
    return [...this.categories]
      .sort(
        (a, b) =>
          (groupPos.get(a.CategoryGroupID) ?? 0) - (groupPos.get(b.CategoryGroupID) ?? 0) ||
          a.Position - b.Position
      )
      .map((c) => ({
        id: c.ID,
        name: c.Name,
        groupId: c.CategoryGroupID,
        group: groupName.get(c.CategoryGroupID) ?? '',
      }));
  }

  async account(query: string | number): Promise<RawAccount> {
    const list = await this.listAccounts();
    const hit = pick(
      'account',
      list.map((a) => ({ id: a.ID, label: a.Name })),
      query
    );
    return list.find((a) => a.ID === hit.id)!;
  }

  /** A category by id, name, or `Group/Name` (also `Group: Name`). */
  async category(query: string | number): Promise<CategoryView> {
    const list = await this.listCategories();
    const q = typeof query === 'string' ? query.replace(/\s*:\s*/, '/') : query;
    const hit = pick(
      'category',
      list.map((c) => ({ id: c.id, label: c.name, alt: `${c.group}/${c.name}` })),
      q
    );
    return list.find((c) => c.id === hit.id)!;
  }

  async accountName(id: number): Promise<string> {
    return (await this.listAccounts()).find((a) => a.ID === id)?.Name ?? String(id);
  }

  /** The currency of account `id` (undefined when it is not one of this budget's). */
  async accountCurrency(id: number | null | undefined): Promise<string | undefined> {
    return (await this.listAccounts()).find((a) => a.ID === id)?.Currency;
  }

  private budgetCur?: string | null;

  /** The budget's own currency (assignments, moves, Ready to Assign): the client's budget, else the default. */
  async budgetCurrency(): Promise<string | null> {
    if (this.budgetCur === undefined) {
      const list =
        await this.client.get<{ id: number; currency?: string; isDefault?: boolean }[]>(
          '/v1/budgets'
        );
      const id = this.client.budgetId;
      const b = list.find((x) => (id === undefined ? x.isDefault : x.id === id));
      this.budgetCur = b?.currency ?? null;
    }
    return this.budgetCur;
  }

  /** Rows as TransactionViews, each amount in its account's currency. */
  async txViews(rows: RawTx[]): Promise<TransactionView[]> {
    const budget = await this.budgetCurrency();
    const out: TransactionView[] = [];
    for (const t of rows) out.push(txView(t, await this.accountCurrency(t.AccountID), budget));
    return out;
  }
}

export function assertMonth(m: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m))
    throw new UsageError(`invalid month "${m}" (use YYYY-MM)`);
  return m;
}
/** A real calendar day as YYYY-MM-DD (2026-02-31 is not one). */
export function assertDate(d: string, what = 'date'): string {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00Z`) : undefined;
  if (!t || Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d)
    throw new UsageError(`invalid ${what} "${d}" (use a real day as YYYY-MM-DD)`);
  return d;
}
/** since/until filters: real days, since not after until. */
export function assertRange(since?: string, until?: string): void {
  if (since !== undefined) assertDate(since, 'since date');
  if (until !== undefined) assertDate(until, 'until date');
  if (since !== undefined && until !== undefined && since > until)
    throw new UsageError(`until (${until}) is before since (${since})`);
}
/** The last day of a YYYY-MM month. */
export const lastDay = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const pad = (n: number) => String(n).padStart(2, '0');
export const today = (now = new Date()): string =>
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
export const thisMonth = (now = new Date()): string => today(now).slice(0, 7);

export function requireWrite(rights: string): void {
  if (rights !== 'write')
    throw new CliError(
      'this connection is read-only',
      'make a read+write access key in Budgero and run `budgero connect`'
    );
}
