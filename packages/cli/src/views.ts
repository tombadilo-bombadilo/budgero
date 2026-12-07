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
  balance: number;
  clearedBalance: number;
}
export const accountView = (a: RawAccount): AccountView => ({
  id: a.ID,
  name: a.Name,
  type: a.Type,
  currency: a.Currency,
  onBudget: Boolean(a.OnBudget),
  closed: Boolean(a.Archived),
  balance: toDecimal(a.BalanceNative),
  clearedBalance: toDecimal((a.BalanceNative ?? 0) - (a.UnclearedNative ?? 0)),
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
export function txView(t: RawTx): TransactionView {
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
    amount: toDecimal(inflow - outflow),
    cleared: Boolean(t.Cleared || t.Reconciled),
    reconciled: Boolean(t.Reconciled),
    transferAccount: t.TransferAccountName ?? null,
    ...(t.splits
      ? {
          splits: t.splits.map((s) => ({
            categoryId: s.categoryId,
            category: s.category,
            amount: toDecimal((s.inflow ?? 0) - (s.outflow ?? 0)),
            memo: s.memo ?? '',
            payee: s.payee ?? '',
          })),
        }
      : {}),
  };
}

export interface MonthView {
  month: string;
  readyToAssign: number;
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
export function monthView(m: RawMonth): MonthView {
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
      assigned: toDecimal(r.Assigned),
      activity: toDecimal(r.Activity),
      available: toDecimal(r.Available),
    });
    g.assigned += r.Assigned ?? 0;
    g.activity += r.Activity ?? 0;
    g.available += r.Available ?? 0;
  }
  return {
    month: m.month,
    readyToAssign: toDecimal(m.readyToAssign?.readyToAssign),
    groups: [...groups.values()].map((g) => ({
      ...g,
      assigned: toDecimal(g.assigned),
      activity: toDecimal(g.activity),
      available: toDecimal(g.available),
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
}

export function assertMonth(m: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m))
    throw new UsageError(`invalid month "${m}" (use YYYY-MM)`);
  return m;
}
export function assertDate(d: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)))
    throw new UsageError(`invalid date "${d}" (use YYYY-MM-DD)`);
  return d;
}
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
