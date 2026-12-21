import type { TransactionRestoreSnapshot } from '@budgero/core/browser';
import { latestUndoId, useUndoStore, type OpCall } from '@shared/mutations/UndoStore';
import type { ConversionRuntime } from './transfer-conversion-ops';

type Services = ReturnType<ConversionRuntime['services']>;

/** One snapshot holding everything the given ones hold (they never share a row). */
function mergeSnapshots(snapshots: TransactionRestoreSnapshot[]): TransactionRestoreSnapshot {
  const dependents = new Map<string, TransactionRestoreSnapshot['dependents'][number]>();
  const links = new Map<string, TransactionRestoreSnapshot['links'][number]>();
  for (const snapshot of snapshots) {
    for (const { table, rows } of snapshot.dependents) {
      const merged = dependents.get(table) ?? { table, rows: [] };
      merged.rows.push(...rows);
      dependents.set(table, merged);
    }
    for (const { table, column, rows } of snapshot.links) {
      const key = `${table}.${column}`;
      const merged = links.get(key) ?? { table, column, rows: [] };
      merged.rows.push(...rows);
      links.set(key, merged);
    }
  }
  return {
    version: 1,
    transactions: snapshots.flatMap((snapshot) => snapshot.transactions),
    dependents: [...dependents.values()],
    links: [...links.values()],
  };
}

/**
 * The same undo and redo as the per-row steps, as one delete and one restore each.
 * Every step recalculates the balances of the accounts it touches, so a step per row
 * would block the page for seconds on a large ledger. Null: keep the per-row steps.
 */
function compactOps(
  services: Services,
  undo: OpCall[]
): { undo: OpCall[]; redo?: OpCall[] } | null {
  const transferIds: string[] = [];
  const snapshots: TransactionRestoreSnapshot[] = [];
  const others: OpCall[] = [];
  for (const call of undo) {
    const { transferId, snapshot, replace } = call.args;
    if (call.op === 'transactions.deleteTransfer') transferIds.push(transferId as string);
    else if (call.op === 'transactions.restore' && !replace)
      snapshots.push(snapshot as TransactionRestoreSnapshot);
    // The Transfers category, when the first transfer had to create it.
    else if (call.op.startsWith('categories.') || call.op.startsWith('categoryGroups.'))
      others.push(call);
    else return null;
  }
  if (transferIds.length + snapshots.length < 3) return null;

  const { transactions } = services;
  const legIds = transferIds.flatMap((id) =>
    transactions.getTransactionsByTransferID(id).map((leg) => leg.ID)
  );
  const original = mergeSnapshots(snapshots);
  const originalIds = original.transactions.map((row) => Number(row.ID));
  return {
    undo: [
      ...(legIds.length ? [{ op: 'transactions.deleteBatch', args: { ids: legIds } }] : []),
      ...others,
      { op: 'transactions.restore', args: { snapshot: original } },
    ],
    // The restored transfers would miss a category that undo removed again.
    ...(others.length === 0 && legIds.length > 0
      ? {
          redo: [
            { op: 'transactions.deleteBatch', args: { ids: originalIds } },
            {
              op: 'transactions.restore',
              args: { snapshot: transactions.captureRestoreSnapshot(legIds) },
            },
          ],
        }
      : {}),
  };
}

/** Call as the last step of the batch's own undo group; `before` is the entry it started after. */
export function compactBulkUndo(services: Services, before: string | undefined): void {
  const { past, groupDepth } = useUndoStore.getState();
  const entry = past[past.length - 1];
  if (!entry || groupDepth !== 1 || latestUndoId() === before) return;
  try {
    const compact = compactOps(services, entry.undo);
    if (!compact) return;
    useUndoStore.setState((s) => ({
      past: s.past.map((item) => (item === entry ? { ...item, ...compact } : item)),
    }));
  } catch (error) {
    console.warn('[bulkTransfer] Keeping the per-row undo steps', error);
  }
}
