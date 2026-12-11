import { Trans, useLingui } from '@lingui/react/macro';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  extractDateKey,
  isFutureDate,
  groupTransactionsByDateKey,
  formatShortDate,
  parseDateKey,
} from '@shared/lib/date-utils';
import { toast } from 'sonner';
import { MobileTransactionCard } from '@features/transactions/ui/mobile-transaction-card';
import { Button } from '@shared/ui/button';
import { Loader2 } from 'lucide-react';
import { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { SwipeRow } from '@shared/ui/SwipeRow';
import { DeleteTransactionDialog } from '@features/transactions/ui/DeleteTransactionDialog';
import { RecategorizeDialog } from '@features/transactions/ui/RecategorizeDialog';
import { useUiStore } from '@shared/store/useUiStore';
import { useAccounts } from '@entities/account/api/useAccounts';
import { useDeleteTransaction } from '@entities/transaction/api/useTransactions';
import { useTransactionCellCommit } from '@features/transactions/api/useTransactionCellCommit';
import { cn } from '@shared/lib/utils';
import { toastError } from '@shared/lib/errors';
import {
  hasReadOnlyTransferCategory,
  transferHasOffBudgetLeg,
} from '@features/transactions/lib/transfer-category';
import { OPAQUE_CARD_SURFACE } from '@features/budget-planning/ui/mobile-table-columns';

/** Denser than Planning's MOBILE_TIGHT_ROW_PY — ledger rows, not budget cells. */
const TX_TIGHT_ROW_PY = 'py-0.5 min-h-6';
const TX_TIGHT_INITIAL_COUNT = 50;

interface MobileTransactionListProps {
  transactions: GetTransactionsByAccountRow[];
  rowSelection: Record<string, boolean>;
  page: number;
  pageSize: number;
  isPending: boolean;
  pendingId?: number;
  accountLocalizer: Intl.NumberFormat;
  globalLocalizer: Intl.NumberFormat;
  currentFormatter: Intl.NumberFormat;
  transactionCurrencyDisplay: 'budget' | 'account';
  getPrimaryInflow: (transaction: GetTransactionsByAccountRow) => number;
  getPrimaryOutflow: (transaction: GetTransactionsByAccountRow) => number;
  getSecondaryInflow: (transaction: GetTransactionsByAccountRow) => number;
  getSecondaryOutflow: (transaction: GetTransactionsByAccountRow) => number;
  onCellCommit: (
    transactionId: number,
    columnId: string,
    newVal: string | number | Date | null
  ) => void;
  onSelectionChange: (rowId: string, checked: boolean) => void;
  hideAccountColumn?: boolean;
  hideSecondaryAmounts?: boolean;
  budgetId: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  onNextPage: () => void | Promise<void>;
  onPreviousPage: () => void;
  currentPage: number;
  totalPages: number;
  isLoadingMore?: boolean;
  footerSize?: 'default' | 'compact';
  stickyFooter?: boolean;
  /** A column sort is active: keep the given order and hide running balances. */
  sorted?: boolean;
  /** Mobile Tight: sticky date headers + dense ledger rows + infinite scroll. */
  tight?: boolean;
  /** Tight infinite scroll: fetch the next server page when the list nears its end. */
  onReachEnd?: () => void | Promise<void>;
  hasMoreFromServer?: boolean;
}

/** Date headers over runs of same-day rows, keeping the rows' (sorted) order. */
function groupConsecutiveByDate(items: GetTransactionsByAccountRow[]) {
  const groups: { key: string; date: Date | null; transactions: GetTransactionsByAccountRow[] }[] =
    [];
  for (const item of items) {
    const dateKey = extractDateKey(item.Date);
    const last = groups[groups.length - 1];
    if (last && last.key.startsWith(`${dateKey}#`)) {
      last.transactions.push(item);
    } else {
      groups.push({
        key: `${dateKey}#${groups.length}`,
        date: dateKey === 'unknown' ? null : parseDateKey(dateKey),
        transactions: [item],
      });
    }
  }
  return groups;
}

export const MobileTransactionList = React.memo(function MobileTransactionList({
  transactions,
  rowSelection,
  page,
  pageSize,
  isPending,
  pendingId,
  accountLocalizer,
  globalLocalizer,
  currentFormatter,
  transactionCurrencyDisplay,
  getPrimaryInflow,
  getPrimaryOutflow,
  getSecondaryInflow,
  getSecondaryOutflow,
  onCellCommit,
  onSelectionChange,
  hideAccountColumn = false,
  hideSecondaryAmounts = false,
  budgetId,
  hasNextPage,
  hasPreviousPage,
  onNextPage,
  onPreviousPage,
  currentPage,
  totalPages,
  isLoadingMore = false,
  footerSize = 'default',
  stickyFooter = true,
  sorted = false,
  tight = false,
  onReachEnd,
  hasMoreFromServer = false,
}: MobileTransactionListProps) {
  const { t } = useLingui();

  const selectedBudget = useUiStore((s) => s.selectedBudget);
  const { data: accounts } = useAccounts(selectedBudget?.ID || 0);
  const cellCommit = useTransactionCellCommit();
  const deleteTransaction = useDeleteTransaction();
  const effectiveBudgetId = budgetId || selectedBudget?.ID || 0;
  const isCompactFooter = footerSize === 'compact';
  const containerClasses = cn('space-y-0', stickyFooter && isCompactFooter && 'pb-6');
  const mobileBottomNavHeight = t`var(--mobile-bottom-nav-height, 96px)`;

  const resolveAccountIdForTransaction = (tx: GetTransactionsByAccountRow) => {
    const name = tx.Account;
    const acc = accounts?.find((a) => a.Name === name);
    return acc?.ID || 0;
  };

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [activeTransaction, setActiveTransaction] = useState<GetTransactionsByAccountRow | null>(
    null
  );
  const [recatOpen, setRecatOpen] = useState(false);
  const initialVisible = Math.max(pageSize, TX_TIGHT_INITIAL_COUNT);
  const [visibleCount, setVisibleCount] = useState(initialVisible);
  const [windowKey, setWindowKey] = useState(() => ({
    tight,
    headId: transactions[0]?.ID,
    pageSize,
  }));
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef(false);
  const selectedTransactionId = React.useMemo(() => {
    const raw = localStorage.getItem('expandTransactionId');
    const id = raw ? parseInt(raw) : NaN;
    return Number.isNaN(id) ? null : id;
  }, []);

  // Reset the infinite window when filters/search change the list head (render-time
  // adjust — avoids setState-in-effect cascading renders).
  const listHeadId = transactions[0]?.ID;
  if (
    tight !== windowKey.tight ||
    listHeadId !== windowKey.headId ||
    pageSize !== windowKey.pageSize
  ) {
    setWindowKey({ tight, headId: listHeadId, pageSize });
    setVisibleCount(initialVisible);
  } else if (tight && visibleCount > initialVisible && transactions.length < visibleCount) {
    // Only shrink a window that grew: a short list (fewer rows than the first
    // window) must not set state on every render, or React stops with error 301.
    setVisibleCount(initialVisible);
  }

  // Slice data for current page — or a growing window in Tight infinite mode.
  const paginatedTransactions = useMemo(() => {
    if (tight) {
      return transactions.slice(0, visibleCount);
    }
    const startIndex = page * pageSize;
    const endIndex = startIndex + pageSize;
    return transactions.slice(startIndex, endIndex);
  }, [transactions, page, pageSize, tight, visibleCount]);

  useEffect(() => {
    if (!tight) return;
    const el = sentinelRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const hit = entries[0]?.isIntersecting;
        if (!hit || loadingMoreRef.current) return;

        const hasLocalMore = visibleCount < transactions.length;
        const canFetchMore = hasMoreFromServer && !!onReachEnd;
        if (!hasLocalMore && !canFetchMore) return;

        loadingMoreRef.current = true;
        const step = Math.max(pageSize, TX_TIGHT_INITIAL_COUNT);
        if (hasLocalMore) {
          setVisibleCount((count) => Math.min(count + step, transactions.length));
          loadingMoreRef.current = false;
          return;
        }

        void Promise.resolve(onReachEnd?.())
          .then(() => {
            setVisibleCount((count) => count + step);
          })
          .finally(() => {
            loadingMoreRef.current = false;
          });
      },
      { root: null, rootMargin: '240px 0px', threshold: 0 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [tight, visibleCount, transactions.length, pageSize, hasMoreFromServer, onReachEnd]);

  // Group transactions by date, timezone-agnostic, newest first
  // While sorted by another column, a header starts each run of same-day rows.
  const groupedTransactions = useMemo(() => {
    if (sorted) return groupConsecutiveByDate(paginatedTransactions);
    return groupTransactionsByDateKey(paginatedTransactions, (transaction) => transaction.Date);
  }, [paginatedTransactions, sorted]);

  if (paginatedTransactions.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 px-4">
        <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
          <svg
            className="w-8 h-8 text-muted-foreground"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
            />
          </svg>
        </div>
        <div className="text-center">
          <p className="text-lg font-medium text-muted-foreground mb-2">
            <Trans>No transactions found</Trans>
          </p>
          <p className="text-sm text-muted-foreground/70">
            <Trans>Try adjusting your search filters or add a new transaction</Trans>
          </p>
        </div>
        {/* Bottom spacer so empty state doesn't hide behind mobile bottom nav */}
        {totalPages <= 1 && <div className="sm:hidden" style={{ height: mobileBottomNavHeight }} />}
      </div>
    );
  }

  const showPagedFooter = !tight && totalPages > 1;

  return (
    <div className={containerClasses}>
      {/* Grouped Transaction Cards */}
      <div className={cn(tight ? 'min-h-[400px] space-y-0' : 'min-h-[400px] space-y-3')}>
        {groupedTransactions.map(({ key, date, transactions: dayTransactions }) => {
          const displayDate = date
            ? formatShortDate(date, {
                hideCurrentYear: true,
                weekday: tight ? 'short' : 'long',
              })
            : t`Unknown date`;

          return (
            <div key={key} className="space-y-0">
              {/* Date Header — sticky handoff like Planning category groups */}
              <div
                className={cn(
                  tight
                    ? cn(
                        'sticky z-20 px-2 select-none',
                        'top-[var(--transactions-chrome-offset,0px)]',
                        OPAQUE_CARD_SURFACE,
                        'border-b border-border/50 shadow-sm',
                        'motion-safe:transition-shadow motion-safe:duration-150',
                        TX_TIGHT_ROW_PY
                      )
                    : 'bg-background/95 backdrop-blur-sm -mx-3 px-3 py-1.5 mb-1.5'
                )}
                data-transactions-date-sticky={tight ? '' : undefined}
              >
                <h3
                  className={cn(
                    tight
                      ? 'text-[0.625rem] font-semibold uppercase tracking-wide text-foreground/90'
                      : 'text-xs font-medium text-foreground/80 tracking-wide'
                  )}
                >
                  {displayDate}
                </h3>
              </div>

              {/* Transactions for this date */}
              <div className="space-y-0">
                {dayTransactions.map((transaction) => {
                  const isSelected = rowSelection[transaction.ID.toString()] || false;
                  const forceExpand = selectedTransactionId === transaction.ID;
                  const isFutureTransaction = isFutureDate(transaction.Date);
                  const isTransferCategoryReadOnly = hasReadOnlyTransferCategory(transaction);

                  return (
                    <SwipeRow
                      key={transaction.ID}
                      captureClicks
                      animatedSnapBack
                      ignoreVerticalSwipes
                      onRightAction={() => {
                        setActiveTransaction(transaction);
                        setConfirmDeleteOpen(true);
                      }}
                      onLeftAction={
                        isTransferCategoryReadOnly
                          ? undefined
                          : () => {
                              setActiveTransaction(transaction);
                              setRecatOpen(true);
                            }
                      }
                    >
                      <MobileTransactionCard
                        transaction={transaction}
                        isSelected={isSelected}
                        isPending={isPending}
                        pendingId={pendingId}
                        accountLocalizer={accountLocalizer}
                        globalLocalizer={globalLocalizer}
                        currentFormatter={currentFormatter}
                        transactionCurrencyDisplay={transactionCurrencyDisplay}
                        getPrimaryInflow={getPrimaryInflow}
                        getPrimaryOutflow={getPrimaryOutflow}
                        getSecondaryInflow={getSecondaryInflow}
                        getSecondaryOutflow={getSecondaryOutflow}
                        onSelectionChange={(checked) =>
                          onSelectionChange(transaction.ID.toString(), checked)
                        }
                        onCellCommit={onCellCommit}
                        hideAccountColumn={hideAccountColumn}
                        hideSecondaryAmounts={hideSecondaryAmounts}
                        budgetId={effectiveBudgetId}
                        forceExpand={forceExpand}
                        isFutureTransaction={Boolean(isFutureTransaction)}
                        hideRunningBalance={sorted || tight}
                        hideSelection={tight}
                        tight={tight}
                      />
                    </SwipeRow>
                  );
                })}
              </div>
            </div>
          );
        })}

        {tight && (
          <div
            ref={sentinelRef}
            className="flex h-8 items-center justify-center"
            aria-hidden={
              !(isLoadingMore || visibleCount < transactions.length || hasMoreFromServer)
            }
          >
            {(isLoadingMore || visibleCount < transactions.length || hasMoreFromServer) && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
            )}
          </div>
        )}

        {/* Loading indicator when fetching more */}
        {!tight && isLoadingMore && (
          <div className="flex justify-center py-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Trans>
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading more transactions...
              </Trans>
            </div>
          </div>
        )}
      </div>

      {/* Bottom spacer when no pagination (prevents overlap with mobile nav).
          Tight registers use a fixed-height shell that already clears the nav. */}
      {!tight && totalPages <= 1 && (
        <div className="sm:hidden" style={{ height: mobileBottomNavHeight }} />
      )}
      {tight && <div className="sm:hidden h-4" aria-hidden />}

      {/* Pagination Controls (hidden in Tight infinite mode / single page) */}
      {showPagedFooter && (
        <div
          className={cn(
            'flex items-center justify-between border-t border-border/50 bg-background/95 backdrop-blur',
            isCompactFooter ? 'pt-3 pb-6' : 'pt-4',
            stickyFooter && 'sticky'
          )}
          style={
            isCompactFooter
              ? stickyFooter
                ? { bottom: '0.5rem' }
                : undefined
              : {
                  bottom: stickyFooter ? mobileBottomNavHeight : undefined,
                  paddingBottom: stickyFooter ? '1rem' : mobileBottomNavHeight,
                }
          }
        >
          <Button
            variant="outline"
            size="sm"
            onClick={onPreviousPage}
            disabled={!hasPreviousPage}
            className="flex items-center gap-2"
          >
            <Trans>
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 19l-7-7 7-7"
                />
              </svg>
              Previous
            </Trans>
          </Button>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">
              <Trans>
                Page {currentPage + 1} of {totalPages}
              </Trans>
            </span>
            <div className="flex gap-1">
              {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                let pageNum;
                if (totalPages <= 5) {
                  pageNum = i;
                } else if (currentPage < 3) {
                  pageNum = i;
                } else if (currentPage > totalPages - 4) {
                  pageNum = totalPages - 5 + i;
                } else {
                  pageNum = currentPage - 2 + i;
                }

                return (
                  <div
                    key={pageNum}
                    className={`w-2 h-2 rounded-full transition-colors ${
                      pageNum === currentPage ? 'bg-primary' : 'bg-muted'
                    }`}
                  />
                );
              })}
            </div>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={onNextPage}
            disabled={!hasNextPage}
            className="flex items-center gap-2"
          >
            <Trans>
              Next
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5l7 7-7 7"
                />
              </svg>
            </Trans>
          </Button>
        </div>
      )}
      <DeleteTransactionDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        isPending={deleteTransaction.isPending}
        onConfirm={async () => {
          if (!activeTransaction) return;
          const accountId = resolveAccountIdForTransaction(activeTransaction);
          try {
            await deleteTransaction.mutateAsync({
              transactionId: Number(activeTransaction.ID),
              accountId,
            });
            toast.success(t`Transaction deleted`, {
              description: t`The transaction has been permanently removed.`,
            });
            setConfirmDeleteOpen(false);
            setActiveTransaction(null);
          } catch (error) {
            toastError('Failed to delete transaction', error, 'Please try again.');
          }
        }}
      />

      {/* Recategorize dialog */}
      <RecategorizeDialog
        open={recatOpen}
        onOpenChange={setRecatOpen}
        budgetId={selectedBudget?.ID || 0}
        hasTransaction={!!activeTransaction}
        includeTransfers={activeTransaction ? transferHasOffBudgetLeg(activeTransaction) : false}
        onCategorySelect={(categoryId) => {
          if (!activeTransaction) return;
          const accountId = resolveAccountIdForTransaction(activeTransaction);
          cellCommit.mutate(Number(activeTransaction.ID), 'CategoryID', categoryId, {
            accountId,
          });
          setRecatOpen(false);
          setActiveTransaction(null);
        }}
      />
    </div>
  );
});
