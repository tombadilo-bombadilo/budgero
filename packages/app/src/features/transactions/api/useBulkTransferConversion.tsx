import * as React from 'react';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Account, GetTransactionsByAccountRow } from '@budgero/core/browser';
import { useCategories } from '@entities/category/api/useCategories';
import { toastError } from '@shared/lib/errors';
import { applyOpInvalidations } from '@shared/lib/query-utils';
import { latestUndoId, useUndoStore } from '@shared/mutations/UndoStore';
import { useRuntime } from '@shared/runtime/runtime-provider';
import { useUiStore } from '@shared/store/useUiStore';
import type { BulkSelectionRow, BulkTransferPlan } from '@features/transactions/lib/bulk-transfer';
import { BulkTransferDialog } from '@features/transactions/ui/BulkTransferDialog';
import { loadBulkTransferPlan, runBulkTransfer } from './bulk-transfer-ops';
import type { BulkTransferCallOptions } from './transfer-conversion-context';

interface BulkSession {
  ownAccount: Account;
  selected: BulkSelectionRow[];
  onConverted?: (convertedIds: number[]) => void;
}

/**
 * Converts several transactions of one account to transfers with one other account:
 * preview per row, one confirmation, one undo entry.
 */
export function useBulkTransferConversion({
  rows,
  accounts,
}: {
  rows: GetTransactionsByAccountRow[];
  accounts: Account[];
}) {
  const { t } = useLingui();
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const budgetId = useUiStore(
    (state) => state.selectedAccount?.BudgetID || state.selectedBudget?.ID || 0
  );
  const budgetCurrency = useUiStore((state) => state.selectedBudget?.DisplayCurrency);
  const undoItem = useUndoStore((state) => state.undoItem);
  const { data: categories } = useCategories(budgetId);
  const [session, setSession] = React.useState<BulkSession | null>(null);
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(null);
  const runningRef = React.useRef(false);

  const requestBulkConversion = React.useCallback(
    (accountId: number, transactionIds: number[], options?: BulkTransferCallOptions) => {
      const ownAccount = accounts.find((account) => account.ID === accountId);
      if (!ownAccount || runningRef.current) return;
      const wanted = new Set(transactionIds);
      setSession({
        ownAccount,
        selected: rows
          .filter((row) => wanted.has(row.ID))
          .map((row) => ({
            id: row.ID,
            date: row.Date,
            title: row.Payee || row.Memo || '—',
            projected: Boolean(row.IsProjected) || row.ID <= 0,
          })),
        onConverted: options?.onConverted,
      });
    },
    [accounts, rows]
  );

  const loadPlan = React.useCallback(
    async (targetAccount: Account): Promise<BulkTransferPlan | null> => {
      if (!session || !categories) return null;
      return loadBulkTransferPlan({
        runtime,
        categories,
        selected: session.selected,
        ownAccount: session.ownAccount,
        targetAccount,
      });
    },
    [categories, runtime, session]
  );

  const handleConfirm = React.useCallback(
    async (plan: BulkTransferPlan): Promise<boolean> => {
      if (!session || !categories || runningRef.current) return false;
      const targetAccount = accounts.find((account) => account.ID === plan.targetAccount.ID);
      if (!targetAccount) return false;

      runningRef.current = true;
      setProgress({ done: 0, total: 0 });
      const undoBefore = latestUndoId();
      try {
        const { linked, created, changed, convertedIds } = await runBulkTransfer({
          context: { runtime, categories, budgetId, budgetCurrency },
          plan: { ...plan, targetAccount },
          selected: session.selected,
          undoLabel: t`Convert to transfers`,
          onProgress: (done, total) => setProgress({ done, total }),
        });
        const count = convertedIds.length;
        if (count === 0) {
          toast.info(t`Nothing was converted`, {
            description: t`These transactions changed since the preview. Check the updated preview.`,
          });
          return false;
        }

        const undoId = latestUndoId();
        const parts = [
          linked > 0 ? plural(linked, { one: '# linked', other: '# linked' }) : null,
          created > 0 ? plural(created, { one: '# added', other: '# added' }) : null,
          changed > 0
            ? plural(changed, {
                one: '# changed since the preview and was skipped',
                other: '# changed since the preview and were skipped',
              })
            : null,
        ];
        toast.success(
          plural(count, {
            one: `# transaction converted to a transfer with ${targetAccount.Name}`,
            other: `# transactions converted to transfers with ${targetAccount.Name}`,
          }),
          {
            description: parts.filter(Boolean).join(' · '),
            action:
              undoId && undoId !== undoBefore
                ? {
                    label: t`Undo`,
                    onClick: () => {
                      undoItem(undoId).catch((error: unknown) =>
                        toastError(t`Failed to undo the conversion`, error)
                      );
                    },
                  }
                : undefined,
          }
        );
        session.onConverted?.(convertedIds);
        return true;
      } catch (error) {
        toastError(t`Couldn't convert to transfers. Nothing was changed.`, error);
        return false;
      } finally {
        runningRef.current = false;
        setProgress(null);
        // Every step skipped its own refresh (runTransferConversion's batch mode).
        applyOpInvalidations(queryClient, 'transactions.addTransfer');
        applyOpInvalidations(queryClient, 'rules.execute');
      }
    },
    [accounts, budgetCurrency, budgetId, categories, queryClient, runtime, session, t, undoItem]
  );

  const bulkDialog = (
    <BulkTransferDialog
      open={session !== null}
      onOpenChange={(open) => {
        if (!open && !runningRef.current) setSession(null);
      }}
      ownAccount={session?.ownAccount ?? null}
      selectedCount={session?.selected.length ?? 0}
      accounts={accounts}
      loadPlan={loadPlan}
      onConfirm={handleConfirm}
      progress={progress}
    />
  );

  return { requestBulkConversion, bulkDialog };
}
