import { create } from 'zustand';
import {
  asMilli,
  type SplitMirrorAmounts,
  type Services,
  type TransactionService,
} from '@budgero/core/browser';
import {
  prepareSplitMutationLines,
  type UpsertSplitLineInput,
} from '@entities/transaction/api/splits';
import {
  normalizeSplitLines,
  readReceivedAmount,
  splitMirrorRateMessage,
} from '@budgero/ops/shared';
import {
  deleteChanges,
  guardRow,
  markReconcileStale,
  markReconcileStaleForRows,
  reconciledAccountsChanged,
  type GuardAccount,
  type GuardRow,
  type ReconciledChange,
  type ReconciledChangeAction,
} from './reconcile-guard';

/**
 * Ask before an edit that changes the bank amount of a reconciled
 * transaction. Saving it marks the row uncleared (core:
 * unreconcileIfNativeChanged), so it needs reconciling again. One dialog
 * (ReconciledEditConfirmHost, mounted in the dashboard layout) serves every
 * edit entry point: register cells on desktop and mobile, the split editors
 * and the transfer rate dialog.
 */

/**
 * 'row': a register or split amount edit; 'transfer': the transfer rate /
 * amounts dialog; 'history': an add, delete, date or account change that
 * alters a reconciled balance (reconcile-guard.ts).
 */
export type ReconciledEditKind = 'row' | 'transfer' | 'history';

interface PendingConfirm {
  kind: ReconciledEditKind;
  /** 'history': the accounts whose reconciled balance changes. */
  accounts?: GuardAccount[];
  /** 'history': what the user is doing (the confirm button says it). */
  action?: ReconciledChangeAction;
  resolve: (confirmed: boolean) => void;
}

interface ReconciledEditConfirmState {
  pending: PendingConfirm | null;
  /** Answer the open question (true = save the edit). */
  settle: (confirmed: boolean) => void;
}

export const useReconciledEditConfirmStore = create<ReconciledEditConfirmState>()((set, get) => ({
  pending: null,
  settle: (confirmed) => {
    const { pending } = get();
    if (!pending) return;
    set({ pending: null });
    pending.resolve(confirmed);
  },
}));

/**
 * Show the dialog; resolves true when the user goes ahead, false when they
 * cancel. `unlockedRowIds`: the reconciled rows the edit unlocks; their
 * accounts are marked "reconcile again" when the user goes ahead.
 */
export function confirmReconciledEdit(
  kind: ReconciledEditKind,
  unlockedRowIds: readonly number[] = []
): Promise<boolean> {
  return askReconciled({ kind }).then((confirmed) => {
    if (confirmed && unlockedRowIds.length) markReconcileStaleForRows(unlockedRowIds);
    return confirmed;
  });
}

function askReconciled(pending: Omit<PendingConfirm, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => {
    // A newer question replaces an unanswered one (that edit is dropped).
    useReconciledEditConfirmStore.getState().settle(false);
    useReconciledEditConfirmStore.setState({ pending: { ...pending, resolve } });
  });
}

/**
 * Ask before an add, delete, date or account change that alters an account's
 * reconciled balance; resolves true when it should go ahead (nothing to ask,
 * or confirmed). Confirmed: the accounts are marked "reconcile again".
 */
export async function confirmReconciledChange(
  changes: readonly ReconciledChange[],
  action: ReconciledChangeAction
): Promise<boolean> {
  const accounts = reconciledAccountsChanged(changes);
  if (!accounts.length) return true;
  const confirmed = await askReconciled({ kind: 'history', accounts, action });
  if (confirmed) markReconcileStale(accounts);
  return confirmed;
}

/** The part of the transaction service the checks need. */
export interface ReconciledEditServices {
  transactions?: {
    reconciledRowsUnlockedByEdit?: (
      transactionId: number,
      columnName: string,
      newValue: unknown
    ) => number[];
  };
}

/** The reconciled rows `updateColumn(transactionId, column, value)` would unlock. */
export function reconciledRowsUnlockedByColumnEdit(
  services: ReconciledEditServices | null | undefined,
  transactionId: number,
  column: string,
  value: unknown
): number[] {
  const preview = services?.transactions?.reconciledRowsUnlockedByEdit;
  if (typeof preview !== 'function') return [];
  try {
    return preview.call(services!.transactions, transactionId, column, value);
  } catch {
    return []; // the edit itself reports the problem
  }
}

/** Whether `updateColumn(transactionId, column, value)` would unlock a reconciled row. */
export function columnEditUnlocksReconciled(
  services: ReconciledEditServices | null | undefined,
  transactionId: number,
  column: string,
  value: unknown
): boolean {
  return reconciledRowsUnlockedByColumnEdit(services, transactionId, column, value).length > 0;
}

/**
 * Ask first when a column edit would unlock a reconciled row; resolves true
 * when the edit should go ahead (nothing to ask, or confirmed).
 */
export async function confirmColumnEdit(
  services: ReconciledEditServices | null | undefined,
  transactionId: number,
  column: string,
  value: unknown
): Promise<boolean> {
  const unlocked = reconciledRowsUnlockedByColumnEdit(services, transactionId, column, value);
  if (!unlocked.length) return true;
  return confirmReconciledEdit('row', unlocked);
}

/**
 * The same for a new total of a split parent (split editors): either side of
 * the total can change.
 */
export async function confirmTotalEdit(
  services: ReconciledEditServices | null | undefined,
  transactionId: number,
  total: { inflow: number; outflow: number },
  currency: 'native' | 'converted'
): Promise<boolean> {
  const unlocked = rowsUnlockedByTotal(services, transactionId, total, currency);
  return unlocked.length ? confirmReconciledEdit('row', unlocked) : true;
}

function rowsUnlockedByTotal(
  services: ReconciledEditServices | null | undefined,
  transactionId: number,
  total: { inflow: number; outflow: number },
  currency: 'native' | 'converted'
): number[] {
  const [inflow, outflow] =
    currency === 'native'
      ? ['InflowNative', 'OutflowNative']
      : ['InflowConverted', 'OutflowConverted'];
  return [
    ...reconciledRowsUnlockedByColumnEdit(services, transactionId, inflow, total.inflow),
    ...reconciledRowsUnlockedByColumnEdit(services, transactionId, outflow, total.outflow),
  ];
}

/** The services a split-save check reads (core TransactionService / SplitService). */
interface SplitSaveServices extends ReconciledEditServices {
  transactions?: ReconciledEditServices['transactions'] &
    Partial<Pick<TransactionService, 'getTransactionByID' | 'splitSaveUnlocksMirrors'>>;
  splits?: Partial<
    Pick<Services['splits'], 'quoteMirrorAmounts' | 'getSplits' | 'getSplitMirrorTransactionIds'>
  >;
}

/**
 * IDs of reconciled transfer mirrors a split-editor save would unlock (their
 * signed bank amount changes) or delete (their line is removed or
 * retargeted), as the core computes them for the save's lines (each editor
 * line as it is sent, `received_amount` included). None when it can't tell:
 * the save then reports its own problem. Throws when an entered amount has
 * no rate for its budget value (the save would be refused).
 */
async function mirrorsUnlockedBySplitSave(
  services: SplitSaveServices | null | undefined,
  transactionId: number,
  total: { inflow: number; outflow: number } | undefined,
  currency: 'native' | 'converted',
  lines: readonly UpsertSplitLineInput[]
): Promise<number[]> {
  const transactions = services?.transactions;
  if (!transactions?.splitSaveUnlocksMirrors || !transactions.getTransactionByID) return [];
  try {
    const prepared = prepareSplitMutationLines([...lines], undefined, currency);
    const normalized = normalizeSplitLines(prepared);
    const received = prepared.map((line) => readReceivedAmount(line));
    const quotes: (SplitMirrorAmounts | null)[] =
      received.some((amount) => amount !== null) && services?.splits?.quoteMirrorAmounts
        ? await services.splits.quoteMirrorAmounts(
            transactions.getTransactionByID.call(transactions, transactionId),
            normalized,
            received
          )
        : [];
    return await transactions.splitSaveUnlocksMirrors.call(transactions, transactionId, {
      ...(total
        ? { amount: { inflow: asMilli(total.inflow), outflow: asMilli(total.outflow), currency } }
        : {}),
      splits: normalized.map((line, index) =>
        quotes[index] ? { ...line, Mirror: quotes[index] } : line
      ),
    });
  } catch (error) {
    // No rate for an entered amount: the save would fail, so say so now,
    // before an editor writes anything (the mobile one saves a new total first).
    const message = splitMirrorRateMessage(error);
    if (message !== null) throw new Error(message);
    return [];
  }
}

/**
 * New transfer lines of a split save: each adds a mirror row to its account
 * on the parent's date (lines whose account already had one keep theirs).
 */
function newMirrorChanges(
  services: SplitSaveServices | null | undefined,
  transactionId: number,
  lines: readonly UpsertSplitLineInput[]
): ReconciledChange[] {
  const transactions = services?.transactions;
  if (!transactions?.getTransactionByID) return [];
  try {
    const parent = transactions.getTransactionByID.call(transactions, transactionId);
    if (!parent) return [];
    const existing = new Map<number, number>();
    for (const line of services?.splits?.getSplits?.(transactionId) ?? []) {
      if (!line.TransferAccountID) continue;
      existing.set(line.TransferAccountID, (existing.get(line.TransferAccountID) ?? 0) + 1);
    }
    const changes: ReconciledChange[] = [];
    for (const line of lines) {
      const accountId = line.transfer_account_id;
      if (!accountId) continue;
      const kept = existing.get(accountId) ?? 0;
      if (kept > 0) existing.set(accountId, kept - 1);
      else changes.push({ kind: 'add', accountId, date: parent.Date });
    }
    return changes;
  } catch {
    return [];
  }
}

/**
 * Ask once before a split-editor save that unlocks a reconciled row (the
 * parent's new total, or a transfer line's mirror changed, removed or
 * retargeted), or whose new transfer line adds a mirror before another
 * account's last reconcile. Resolves true when the save should go ahead.
 */
export async function confirmSplitSave(
  services: SplitSaveServices | null | undefined,
  transactionId: number,
  total: { inflow: number; outflow: number } | undefined,
  currency: 'native' | 'converted',
  lines: readonly UpsertSplitLineInput[]
): Promise<boolean> {
  const mirrors = await mirrorsUnlockedBySplitSave(services, transactionId, total, currency, lines);
  const added = newMirrorChanges(services, transactionId, lines);
  const unlocked = mirrors.length
    ? mirrors
    : total
      ? rowsUnlockedByTotal(services, transactionId, total, currency)
      : [];
  if (!unlocked.length) return confirmReconciledChange(added, 'edit');
  // One question per save: the amount one; the new mirrors' accounts are marked too.
  if (!(await confirmReconciledEdit('row', unlocked))) return false;
  markReconcileStale(reconciledAccountsChanged(added));
  return true;
}

/**
 * Ask before removing every split line when that deletes a reconciled
 * transfer mirror. Resolves true when the clear should go ahead.
 */
export function confirmClearSplits(
  services: SplitSaveServices | null | undefined,
  transactionId: number
): Promise<boolean> {
  let changes: ReconciledChange[] = [];
  try {
    const ids = services?.splits?.getSplitMirrorTransactionIds?.(transactionId) ?? [];
    changes = ids
      .map((id) => guardRow(id))
      .filter((row): row is GuardRow => row !== null)
      .map((row) => ({ kind: 'remove', row }));
  } catch {
    changes = [];
  }
  return confirmReconciledChange(changes, 'edit');
}

/**
 * Ask before deleting `ids` when that removes a reconciled transaction
 * (transfer partners and split mirrors included). `beforeAsk` runs only when
 * the question is shown, e.g. to close the caller's own delete dialog first.
 * Resolves true when the delete should go ahead.
 */
export function confirmReconciledDelete(
  ids: readonly number[],
  beforeAsk?: () => void
): Promise<boolean> {
  const changes = deleteChanges(ids);
  if (beforeAsk && reconciledAccountsChanged(changes).length) beforeAsk();
  return confirmReconciledChange(changes, 'delete');
}
