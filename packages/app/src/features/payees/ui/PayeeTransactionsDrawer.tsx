import { useAccounts } from '@entities/account/api/useAccounts';
import type { TransactionColumnName as DbTransactionColumn } from '@entities/transaction/api/mutations';
import { useAllTransactionsAnalytics } from '@entities/transaction/api/queries';
import { useDeleteTransaction } from '@entities/transaction/api/useTransactions';
import {
  ROWS_PER_PAGE,
  TransactionDialogs,
  TransactionList,
  resolveAccountIdForTx,
  type Transaction,
} from '@features/budget-planning/ui/spending-drawer-mobile';
import { useTransactionCellCommit } from '@features/transactions/api/useTransactionCellCommit';
import { confirmReconciledDelete } from '@features/transactions/ui/reconciled-edit';
import { Trans, useLingui } from '@lingui/react/macro';
import { asMilli, formatMilli } from '@shared/lib/currency/milli';
import { useMaskedLocalizer } from '@shared/lib/privacy/useMaskedLocalizer';
import { useUiStore } from '@shared/store/useUiStore';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@shared/ui/drawer';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

interface PayeeTransactionsDrawerProps {
  open: boolean;
  onClose: () => void;
  budgetId: number | null;
  payeeName: string | null;
}

export const PayeeTransactionsDrawer = React.memo(function PayeeTransactionsDrawer({
  open,
  onClose,
  budgetId,
  payeeName,
}: PayeeTransactionsDrawerProps) {
  const { t } = useLingui();
  const globalLocalizer = useUiStore((state) => state.globalLocalizer);
  const maskedLocalizer = useMaskedLocalizer(globalLocalizer);

  const effectiveBudgetId = budgetId ?? 0;
  const { data: accounts } = useAccounts(effectiveBudgetId);
  const { data: allTransactions = [], isLoading: loading } = useAllTransactionsAnalytics(
    open ? effectiveBudgetId : 0
  );

  const cellCommit = useTransactionCellCommit();
  const deleteTransaction = useDeleteTransaction();

  const [page, setPage] = useState(0);
  const [collapsedDates, setCollapsedDates] = useState<Set<string>>(new Set());
  const [quickViewOpen, setQuickViewOpen] = useState(false);
  const [quickViewTx, setQuickViewTx] = useState<Transaction | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [recatOpen, setRecatOpen] = useState(false);
  const [recatTx, setRecatTx] = useState<Transaction | null>(null);

  const hasActiveOverlay = quickViewOpen || confirmDeleteOpen || recatOpen;

  // Keep a short lingering guard after sub-dialogs close so the click on the
  // close button does not fall through to the Drawer overlay underneath.
  const overlayGuardRef = useRef(false);
  useEffect(() => {
    if (hasActiveOverlay) {
      overlayGuardRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      overlayGuardRef.current = false;
    }, 150);
    return () => window.clearTimeout(timer);
  }, [hasActiveOverlay]);

  const handleSheetOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen && overlayGuardRef.current) return;
      if (!nextOpen) onClose();
    },
    [onClose]
  );

  useEffect(() => {
    queueMicrotask(() => {
      setPage(0);
      setCollapsedDates(new Set());
    });
  }, [payeeName, open]);

  const filteredTransactions = useMemo<Transaction[]>(() => {
    if (!payeeName) return [];
    const target = payeeName.toLowerCase();
    return allTransactions
      .filter((tx) => (tx.Payee ?? '').toLowerCase() === target)
      .map((tx) => ({
        ID: tx.ID,
        Date: String(tx.Date ?? ''),
        Memo: tx.Memo ?? '',
        Account: tx.Account ?? '',
        AccountID: tx.AccountID,
        CategoryID: tx.CategoryID ?? null,
        Category: tx.Category ?? undefined,
        Payee: tx.Payee ?? undefined,
        LabelID: tx.LabelID ?? null,
        Label: tx.Label ?? null,
        LabelColor: tx.LabelColor ?? null,
        InflowConverted: asMilli(Number(tx.InflowConverted ?? 0)),
        OutflowConverted: asMilli(Number(tx.OutflowConverted ?? 0)),
        ExchangeRate: tx.ExchangeRate ?? null,
        ExchangeRateOverride: Boolean(tx.ExchangeRateOverride),
      }))
      .sort((a, b) => {
        const cmp = b.Date.localeCompare(a.Date);
        if (cmp !== 0) return cmp;
        return b.ID - a.ID;
      });
  }, [allTransactions, payeeName]);

  const netAmount = useMemo(() => {
    let sum = 0;
    for (const tx of filteredTransactions) {
      sum += tx.InflowConverted - tx.OutflowConverted;
    }
    return asMilli(sum);
  }, [filteredTransactions]);

  const handleTransactionClick = useCallback((transaction: Transaction) => {
    setQuickViewTx(transaction);
    setQuickViewOpen(true);
  }, []);

  const toggleDateCollapse = useCallback((dateKey: string) => {
    setCollapsedDates((prev) => {
      const next = new Set(prev);
      if (next.has(dateKey)) {
        next.delete(dateKey);
      } else {
        next.add(dateKey);
      }
      return next;
    });
  }, []);

  const handleQuickCommit = useCallback(
    (transactionId: number, columnId: string, newVal: string | number | Date | null) => {
      if (!quickViewTx) return;
      const account = accounts?.find((a) => a.Name === quickViewTx.Account);
      const patch = cellCommit.mutate(transactionId, columnId as DbTransactionColumn, newVal, {
        accountId: account?.ID || 0,
      });
      if (!patch) return;
      setQuickViewTx((prev) => (prev ? ({ ...prev, ...patch } as Transaction) : prev));
    },
    [quickViewTx, accounts, cellCommit]
  );

  const handleDeleteTx = useCallback(async () => {
    if (!quickViewTx) return;
    const accountId = resolveAccountIdForTx(quickViewTx, accounts);
    const go = await confirmReconciledDelete([Number(quickViewTx.ID || quickViewTx.id)], () =>
      setConfirmDeleteOpen(false)
    );
    if (!go) return;
    try {
      await deleteTransaction.mutateAsync({
        transactionId: Number(quickViewTx.ID || quickViewTx.id),
        accountId,
      });
      setConfirmDeleteOpen(false);
      setQuickViewOpen(false);
      setQuickViewTx(null);
    } catch {
      toast.error(t`Failed to delete`);
    }
  }, [quickViewTx, accounts, deleteTransaction, t]);

  const handleRecategorize = useCallback(
    (categoryId: number) => {
      if (!recatTx) return;
      const accountId = resolveAccountIdForTx(recatTx, accounts);
      cellCommit.mutate(Number(recatTx.ID || recatTx.id), 'CategoryID', categoryId, { accountId });
      setRecatOpen(false);
      setRecatTx(null);
    },
    [recatTx, accounts, cellCommit]
  );

  const openRecategorize = useCallback((transaction: Transaction) => {
    setRecatTx(transaction);
    setRecatOpen(true);
  }, []);

  const openDeleteConfirm = useCallback((transaction: Transaction) => {
    setQuickViewTx(transaction);
    setConfirmDeleteOpen(true);
  }, []);

  const count = filteredTransactions.length;

  return (
    <Drawer open={open} onOpenChange={handleSheetOpenChange} dismissible={!hasActiveOverlay}>
      <DrawerContent
        style={{ touchAction: 'pan-y' }}
        className="h-[85vh] data-[vaul-drawer-direction=bottom]:max-h-[85vh] rounded-t-2xl p-0 sm:max-w-[800px] sm:mx-auto flex flex-col bg-background border-t border-border/60 shadow-lg"
      >
        <div
          data-slot="payee-transactions-drawer-scroll"
          className="spending-drawer-scrollbar overflow-y-auto overscroll-contain flex-1 bg-muted/25 p-3 space-y-3"
          style={{ WebkitOverflowScrolling: 'touch', transform: 'translateZ(0)' }}
        >
          <DrawerHeader className="p-0 text-left">
            <div className="rounded-xl border border-border/60 bg-card p-3 shadow-xs flex items-start justify-between gap-3">
              <div className="min-w-0">
                <DrawerTitle className="text-base font-semibold truncate">
                  {payeeName ?? ''}
                </DrawerTitle>
                <DrawerDescription className="text-xs text-muted-foreground mt-0.5">
                  {loading ? (
                    <Trans>Loading transactions...</Trans>
                  ) : count === 1 ? (
                    <Trans>1 transaction</Trans>
                  ) : (
                    <Trans>{count.toLocaleString()} transactions</Trans>
                  )}
                </DrawerDescription>
              </div>
              {!loading && count > 0 && (
                <div className="text-right shrink-0">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
                    <Trans>Net</Trans>
                  </div>
                  <div
                    className={`text-sm font-semibold tabular-nums ${
                      netAmount < 0
                        ? 'text-red-500 dark:text-red-400'
                        : netAmount > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-foreground'
                    }`}
                  >
                    {formatMilli(maskedLocalizer, netAmount)}
                  </div>
                </div>
              )}
            </div>
          </DrawerHeader>

          <TransactionList
            transactions={filteredTransactions}
            loading={loading}
            page={page}
            rowsPerPage={ROWS_PER_PAGE}
            collapsedDates={collapsedDates}
            globalLocalizer={maskedLocalizer}
            onPageChange={setPage}
            onToggleDateCollapse={toggleDateCollapse}
            onTransactionClick={handleTransactionClick}
            onRecategorize={openRecategorize}
            onDelete={openDeleteConfirm}
          />
        </div>
      </DrawerContent>

      <TransactionDialogs
        quickViewOpen={quickViewOpen}
        quickViewTx={quickViewTx}
        onQuickViewClose={() => setQuickViewOpen(false)}
        onQuickCommit={handleQuickCommit}
        isPending={cellCommit.isPending}
        pendingId={cellCommit.pendingId}
        globalLocalizer={globalLocalizer}
        budgetId={effectiveBudgetId}
        confirmDeleteOpen={confirmDeleteOpen}
        onConfirmDeleteClose={() => setConfirmDeleteOpen(false)}
        onOpenDeleteConfirm={() => setConfirmDeleteOpen(true)}
        onDeleteConfirm={handleDeleteTx}
        isDeleting={deleteTransaction.isPending}
        recatOpen={recatOpen}
        recatTx={recatTx}
        onRecatClose={() => setRecatOpen(false)}
        onRecategorize={handleRecategorize}
      />
    </Drawer>
  );
});
