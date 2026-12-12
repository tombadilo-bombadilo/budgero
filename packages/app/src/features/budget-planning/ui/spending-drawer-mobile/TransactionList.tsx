import { Trans, useLingui } from '@lingui/react/macro';
import { memo, useMemo } from 'react';
import { parseISO } from 'date-fns';
import { Button } from '@shared/ui/button';
import { ChevronLeft, ChevronRight, ArrowUpRight, ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { SwipeRow } from '@shared/ui/SwipeRow';
import { formatMilli, sumMilli, type MilliUnits } from '@shared/lib/currency/milli';
import { formatShortDate, getTodayISO, groupTransactionsByDateKey } from '@shared/lib/date-utils';
import { Badge } from '@shared/ui/badge';
import { getTransactionSignedAmount } from './spending-drawer.utils';
import type { TransactionListProps, Transaction } from './types';

function getTransactionKey(transaction: Transaction, index: number): string {
  const primaryId = transaction.ID ?? transaction.id;
  if (primaryId !== undefined && primaryId !== null) return String(primaryId);
  return `${transaction.Date}-${transaction.Account}-${transaction.Memo}-${index}`;
}

export const TransactionList = memo(function TransactionList({
  transactions,
  loading,
  page,
  rowsPerPage,
  collapsedDates,
  globalLocalizer,
  onPageChange,
  onToggleDateCollapse,
  onTransactionClick,
  onRecategorize,
  onDelete,
}: TransactionListProps) {
  const totalPages = Math.ceil(transactions.length / rowsPerPage);

  const paginatedTransactions = useMemo(() => {
    return transactions.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);
  }, [transactions, page, rowsPerPage]);

  // Group paginated transactions by date, newest first (timezone-agnostic)
  const groupedTransactions = useMemo(() => {
    return groupTransactionsByDateKey(paginatedTransactions, (tx) => tx.Date);
  }, [paginatedTransactions]);

  if (loading) {
    return (
      <div className="py-8 text-center text-sm text-muted-foreground">
        <Trans>Loading transactions...</Trans>
      </div>
    );
  }

  return (
    <div className="max-w-full space-y-2">
      <div className="flex items-center justify-between px-0.5">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <Trans>Transactions</Trans>
        </h3>
        <div className="text-xs text-muted-foreground tabular-nums">
          <Trans>{transactions.length} total</Trans>
        </div>
      </div>

      {transactions.length === 0 ? (
        <div className="rounded-xl border border-border/60 bg-card py-8 text-center text-sm text-muted-foreground">
          <Trans>No transactions found for this category.</Trans>
        </div>
      ) : (
        <div className="max-w-full">
          <div className="overflow-hidden rounded-xl border border-border/60 bg-card">
            {groupedTransactions.map(({ key: dateKey, transactions: dateTransactions }) => {
              const isCollapsed = collapsedDates.has(dateKey);
              const totalAmount = sumMilli(dateTransactions.map(getTransactionSignedAmount));

              return (
                <DateGroup
                  key={dateKey}
                  dateKey={dateKey}
                  isCollapsed={isCollapsed}
                  dateTransactions={dateTransactions}
                  totalAmount={totalAmount}
                  globalLocalizer={globalLocalizer}
                  onToggleCollapse={() => onToggleDateCollapse(dateKey)}
                  onTransactionClick={onTransactionClick}
                  onRecategorize={onRecategorize}
                  onDelete={onDelete}
                />
              );
            })}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <Pagination page={page} totalPages={totalPages} onPageChange={onPageChange} />
          )}
        </div>
      )}
    </div>
  );
});

interface DateGroupProps {
  dateKey: string;
  isCollapsed: boolean;
  dateTransactions: Transaction[];
  totalAmount: MilliUnits;
  globalLocalizer: { format: (value: number) => string };
  onToggleCollapse: () => void;
  onTransactionClick: (transaction: Transaction) => void;
  onRecategorize: (transaction: Transaction) => void;
  onDelete: (transaction: Transaction) => void;
}

const DateGroup = memo(function DateGroup({
  dateKey,
  isCollapsed,
  dateTransactions,
  totalAmount,
  globalLocalizer,
  onToggleCollapse,
  onTransactionClick,
  onRecategorize,
  onDelete,
}: DateGroupProps) {
  const displayDate = formatShortDate(parseISO(dateKey), {
    hideCurrentYear: true,
    weekday: 'long',
  });

  return (
    <div className="max-w-full">
      {/* Tinted date header matching MobileTransactionList */}
      <button
        type="button"
        onClick={onToggleCollapse}
        className="flex w-full items-center justify-between gap-2 border-b border-border/50 bg-primary/[0.055] px-3 py-2 text-left transition-colors hover:bg-primary/[0.09]"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[0.6875rem] font-semibold uppercase tracking-wide whitespace-nowrap">
            {displayDate}
          </span>
          {dateKey > getTodayISO() && (
            <Badge variant="outline" className="h-4 px-1 py-0 text-[0.625rem] font-normal">
              <Trans>Upcoming</Trans>
            </Badge>
          )}
          {isCollapsed && (
            <div className="flex min-w-0 items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
              <span className="truncate">
                <Trans>
                  {dateTransactions.length} transaction
                  {dateTransactions.length !== 1 ? 's' : ''}
                </Trans>
              </span>
              <span aria-hidden>·</span>
              <span className="font-mono font-medium tabular-nums whitespace-nowrap">
                {formatMilli(globalLocalizer, totalAmount)}
              </span>
            </div>
          )}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          {!isCollapsed && (
            <span className="text-[0.625rem] font-medium uppercase tracking-wider text-muted-foreground">
              <Trans>Amount</Trans>
            </span>
          )}
          {isCollapsed ? (
            <ChevronDown className="size-3.5 text-muted-foreground" />
          ) : (
            <ChevronUp className="size-3.5 text-muted-foreground" />
          )}
        </span>
      </button>

      {/* Transactions for this date - divided rows matching MobileTransactionList */}
      {!isCollapsed && (
        <div className="divide-y divide-border/30 border-b border-border/30 last:border-b-0">
          {dateTransactions.map((transaction, index) => (
            <TransactionRow
              key={getTransactionKey(transaction, index)}
              transaction={transaction}
              globalLocalizer={globalLocalizer}
              onClick={() => onTransactionClick(transaction)}
              onRecategorize={() => onRecategorize(transaction)}
              onDelete={() => onDelete(transaction)}
            />
          ))}
        </div>
      )}
    </div>
  );
});

interface TransactionRowProps {
  transaction: Transaction;
  globalLocalizer: { format: (value: number) => string };
  onClick: () => void;
  onRecategorize: () => void;
  onDelete: () => void;
}

const TransactionRow = memo(function TransactionRow({
  transaction,
  globalLocalizer,
  onClick,
  onRecategorize,
  onDelete,
}: TransactionRowProps) {
  const { t } = useLingui();

  const signedAmount = getTransactionSignedAmount(transaction);

  return (
    <SwipeRow
      onClick={onClick}
      onLeftAction={onRecategorize}
      onRightAction={onDelete}
      ignoreVerticalSwipes
    >
      <div className="group flex w-full cursor-pointer items-center justify-between gap-2.5 bg-card px-3 py-2.5 transition-colors hover:bg-muted/40">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[0.8125rem] font-medium leading-snug text-foreground">
            {transaction.Memo || t`No memo`}
          </div>
          <div className="truncate text-[0.6875rem] text-muted-foreground">
            {transaction.Account}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div
            className={cn(
              'text-[0.8125rem] font-mono font-semibold tabular-nums text-right whitespace-nowrap',
              signedAmount > 0 && 'text-emerald-600 dark:text-emerald-400',
              signedAmount < 0 && 'text-red-600 dark:text-red-400'
            )}
          >
            {formatMilli(globalLocalizer, signedAmount)}
          </div>
          <ArrowUpRight className="size-3.5 text-muted-foreground/70 transition-colors group-hover:text-foreground" />
        </div>
      </div>
    </SwipeRow>
  );
});

interface PaginationProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}

const Pagination = memo(function Pagination({ page, totalPages, onPageChange }: PaginationProps) {
  const visiblePages = useMemo(() => {
    return Array.from({ length: totalPages })
      .map((_, i) => i)
      .slice(Math.max(0, page - 2), Math.min(totalPages, page + 3));
  }, [totalPages, page]);

  return (
    <div className="mt-3 flex items-center justify-between px-1">
      <Button
        variant="outline"
        size="sm"
        onClick={() => onPageChange(Math.max(0, page - 1))}
        disabled={page === 0}
        className="flex items-center gap-1"
      >
        <Trans>
          <ChevronLeft className="h-3 w-3" />
          Previous
        </Trans>
      </Button>

      <div className="flex items-center gap-1">
        {visiblePages.map((i) => (
          <button
            key={i}
            onClick={() => onPageChange(i)}
            className={cn(
              'h-8 w-8 rounded-md text-xs transition-colors',
              i === page
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted'
            )}
          >
            {i + 1}
          </button>
        ))}
      </div>

      <Button
        variant="outline"
        size="sm"
        onClick={() => onPageChange(Math.min(totalPages - 1, page + 1))}
        disabled={page >= totalPages - 1}
        className="flex items-center gap-1"
      >
        <Trans>
          Next
          <ChevronRight className="h-3 w-3" />
        </Trans>
      </Button>
    </div>
  );
});
