import { budgetScope, useSyncedState } from '@shared/lib/synced-state';
import {
  isReconcileStale,
  RECONCILE_STALE_KEY,
  type GuardAccount,
  type ReconcileStaleMap,
} from './reconcile-guard';

/**
 * Whether the account's reconciled balance was changed (a confirmed edit,
 * see confirmReconciledChange) since its last reconcile.
 */
export function useReconcileStale(
  account: Pick<GuardAccount, 'ID' | 'BudgetID' | 'ReconciledAt'> | null | undefined
): boolean {
  const { value } = useSyncedState<ReconcileStaleMap>(
    account ? budgetScope(account.BudgetID) : null,
    RECONCILE_STALE_KEY
  );
  return isReconcileStale(account, value);
}
