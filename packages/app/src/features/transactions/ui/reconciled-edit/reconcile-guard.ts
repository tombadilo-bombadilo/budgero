import { format, isValid } from 'date-fns';
import type { Services } from '@budgero/core/browser';
import { getRuntime } from '@shared/runtime/global';
import { budgetScope, mergeSyncedState } from '@shared/lib/synced-state';

/**
 * Which edits change an account's reconciled balance, and the question asked
 * before them (triage #62).
 *
 * A reconcile locks the cleared rows dated up to that day (Reconciled = true)
 * and stamps the account's ReconciledAt; the reconciled balance is the sum of
 * the locked rows. It changes when a locked row is deleted, moved to another
 * account or dated after the reconcile day, and the account's reconciled
 * history changes when a row is added (or moved / re-dated) to a day before
 * the reconcile day. Amount edits of locked rows are asked about by the core
 * preview (reconciled-edit-confirm.ts); this file covers the rest.
 */

export interface GuardAccount {
  ID: number;
  Name: string;
  BudgetID: number;
  ReconciledAt?: string | null;
}

export interface GuardRow {
  ID: number;
  AccountID: number;
  Date: string;
  Reconciled?: boolean | number | null;
}

export type ReconciledChange =
  /** A new row (add form, inline row, duplicate, transfer leg). */
  | { kind: 'add'; accountId: number; date: string }
  /** A row that goes away (delete, with its transfer partner / split mirrors). */
  | { kind: 'remove'; row: GuardRow }
  /** A row's date changes. */
  | { kind: 'date'; row: GuardRow; date: string }
  /** A row moves to another account. */
  | { kind: 'account'; row: GuardRow; accountId: number };

/** What the user is about to do (picks the dialog's button). */
export type ReconciledChangeAction = 'add' | 'delete' | 'edit';

/** The local day of the account's last reconcile (YYYY-MM-DD), or null when never reconciled. */
export function reconciledThrough(reconciledAt: string | null | undefined): string | null {
  if (!reconciledAt) return null;
  const at = new Date(reconciledAt);
  return isValid(at) ? format(at, 'yyyy-MM-dd') : null;
}

const day = (date: string) => date.slice(0, 10);

/**
 * IDs of the accounts whose reconciled balance or reconciled history the
 * changes alter, in first-seen order. A new row dated on the reconcile day
 * itself does not count: the statement may or may not include it, and a new
 * row is uncleared, so it waits for the next reconcile like any other.
 */
export function accountsChangedByEdits(
  changes: readonly ReconciledChange[],
  accountOf: (accountId: number) => GuardAccount | null | undefined
): number[] {
  const affected = new Set<number>();
  const cutoff = (accountId: number) => reconciledThrough(accountOf(accountId)?.ReconciledAt);
  const beforeReconcile = (accountId: number, date: string) => {
    const through = cutoff(accountId);
    return through !== null && day(date) < through;
  };

  for (const change of changes) {
    switch (change.kind) {
      case 'add':
        if (beforeReconcile(change.accountId, change.date)) affected.add(change.accountId);
        break;
      case 'remove':
        if (change.row.Reconciled) affected.add(change.row.AccountID);
        break;
      case 'date': {
        const { row } = change;
        if (day(change.date) === day(row.Date)) break;
        if (row.Reconciled) {
          // A locked row moved past the reconcile day leaves the reconciled history.
          const through = cutoff(row.AccountID);
          if (through !== null && day(change.date) > through) affected.add(row.AccountID);
        } else if (
          !beforeReconcile(row.AccountID, row.Date) &&
          beforeReconcile(row.AccountID, change.date)
        ) {
          affected.add(row.AccountID);
        }
        break;
      }
      case 'account': {
        const { row } = change;
        if (change.accountId === row.AccountID) break;
        if (row.Reconciled) {
          affected.add(row.AccountID);
          affected.add(change.accountId);
        } else if (beforeReconcile(change.accountId, row.Date)) {
          affected.add(change.accountId);
        }
        break;
      }
    }
  }
  return [...affected];
}

type GuardServices = {
  accounts?: Partial<Pick<Services['accounts'], 'getAccount'>>;
  transactions?: Partial<
    Pick<Services['transactions'], 'getTransactionByID' | 'getTransactionsForDelete'>
  >;
};

function guardServices(): GuardServices | null {
  try {
    return (getRuntime()?.services() as GuardServices | undefined) ?? null;
  } catch {
    return null; // no runtime yet: nothing to check against
  }
}

function accountLookup(services: GuardServices | null) {
  return (accountId: number): GuardAccount | null => {
    try {
      return (services?.accounts?.getAccount?.(accountId) as GuardAccount | undefined) ?? null;
    } catch {
      return null;
    }
  };
}

/** The stored row, for building a change; null when it can't be read. */
export function guardRow(transactionId: number): GuardRow | null {
  try {
    const row = guardServices()?.transactions?.getTransactionByID?.(transactionId);
    return row ? (row as GuardRow) : null;
  } catch {
    return null;
  }
}

/** One 'remove' per row a delete of `ids` takes away (transfer partners and split mirrors too). */
export function deleteChanges(ids: readonly number[]): ReconciledChange[] {
  if (!ids.length) return [];
  try {
    const rows = guardServices()?.transactions?.getTransactionsForDelete?.([...ids]) ?? [];
    return rows.map((row) => ({ kind: 'remove', row: row as GuardRow }));
  } catch {
    return [];
  }
}

/** The accounts the changes alter (empty: nothing to ask). Read from the open workspace. */
export function reconciledAccountsChanged(changes: readonly ReconciledChange[]): GuardAccount[] {
  if (!changes.length) return [];
  const accountOf = accountLookup(guardServices());
  return accountsChangedByEdits(changes, accountOf)
    .map(accountOf)
    .filter((account): account is GuardAccount => account !== null);
}

/** Synced state key (budget scope): account ID → the ReconciledAt its last edit changed. */
export const RECONCILE_STALE_KEY = 'reconcileStale';

export type ReconcileStaleMap = Record<string, string>;

/**
 * Remember that these accounts' reconciled balance changed since their last
 * reconcile, so the account page says to reconcile again. The mark names the
 * reconcile it belongs to: reconciling again (a new ReconciledAt) ends it.
 */
export function markReconcileStale(accounts: readonly GuardAccount[]): void {
  const byBudget = new Map<number, ReconcileStaleMap>();
  for (const account of accounts) {
    const marks = byBudget.get(account.BudgetID) ?? {};
    marks[String(account.ID)] = account.ReconciledAt ?? '';
    byBudget.set(account.BudgetID, marks);
  }
  for (const [budgetId, set] of byBudget) {
    void mergeSyncedState(budgetScope(budgetId), RECONCILE_STALE_KEY, { set }).catch(() => {
      /* a missing note never blocks the edit */
    });
  }
}

/** Mark the accounts of these rows (as stored now) stale; used after an amount edit is confirmed. */
export function markReconcileStaleForRows(rowIds: readonly number[]): void {
  const services = guardServices();
  const accountOf = accountLookup(services);
  const accounts = new Map<number, GuardAccount>();
  for (const id of rowIds) {
    try {
      const row = services?.transactions?.getTransactionByID?.(id);
      const account = row ? accountOf(row.AccountID) : null;
      if (account) accounts.set(account.ID, account);
    } catch {
      /* gone already */
    }
  }
  if (accounts.size) markReconcileStale([...accounts.values()]);
}

/** Whether the account's reconciled balance changed since it was last reconciled. */
export function isReconcileStale(
  account: Pick<GuardAccount, 'ID' | 'ReconciledAt'> | null | undefined,
  marks: ReconcileStaleMap | null | undefined
): boolean {
  if (!account || !marks || typeof marks !== 'object') return false;
  const mark = marks[String(account.ID)];
  return mark !== undefined && mark === (account.ReconciledAt ?? '');
}

/**
 * The rows an add creates: the transaction, a transfer's other leg, and a
 * mirror for each split line that transfers to another account. `date` as
 * the add handler stores it (local day; today when empty).
 */
export function addChanges(input: {
  date: Date | null | undefined;
  accountId: number;
  transferAccountId?: number | null;
  splitTransferAccountIds?: readonly (number | null | undefined)[];
}): ReconciledChange[] {
  const date = (input.date ?? new Date()).toLocaleDateString('en-CA');
  const accounts = [
    input.accountId,
    input.transferAccountId,
    ...(input.splitTransferAccountIds ?? []),
  ].filter((id): id is number => typeof id === 'number' && Number.isFinite(id) && id > 0);
  return accounts.map((accountId) => ({ kind: 'add', accountId, date }));
}
