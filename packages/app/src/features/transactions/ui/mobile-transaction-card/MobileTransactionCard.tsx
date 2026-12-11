import { Trans } from '@lingui/react/macro';
import { getTodayISO } from '@shared/lib/date-utils';
import {
  RecurringIndicator,
  RecurringOccurrenceActions,
} from '@features/transactions/ui/RecurringOccurrenceActions';
import React from 'react';
import { Card, CardContent } from '@shared/ui/card';
import { Badge } from '@shared/ui/badge';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { useUiStore } from '@shared/store/useUiStore';
import { formatMaskedMilli } from '@shared/lib/privacy/mask-numbers';
import { hasReadOnlyTransferCategory } from '@features/transactions/lib/transfer-category';
import { hasUnsafeTransactionMoney } from '@entities/transaction/lib/money-integrity';
import { cn } from '@shared/lib/utils';
import { useMobileTransactionCardState } from './useMobileTransactionCardState';
import { TransactionCardHeader } from './TransactionCardHeader';
import { TransactionCardAmounts } from './TransactionCardAmounts';
import { TransactionCardActions } from './TransactionCardActions';
import { TransactionCardDetails } from './TransactionCardDetails';

/** Ledger density — tighter than Planning's MOBILE_TIGHT_ROW_PY (py-1 min-h-7). */
const TX_TIGHT_ROW_PY = 'py-0.5 min-h-6';

interface MobileTransactionCardProps {
  transaction: GetTransactionsByAccountRow;
  isSelected: boolean;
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
  onSelectionChange: (checked: boolean) => void;
  onCellCommit: (
    transactionId: number,
    columnId: string,
    newVal: string | number | Date | null
  ) => void;
  hideAccountColumn?: boolean;
  hideSecondaryAmounts?: boolean;
  budgetId: number;
  // Controls for programmatic expansion when navigating from elsewhere
  forceExpand?: boolean;
  // When true, show category as plain text instead of a selector
  readOnlyCategory?: boolean;
  // When true, hides the row selection checkbox in the header
  hideSelection?: boolean;
  // Optional override to display a category name when source shape differs
  displayCategoryOverride?: string;
  // Hide running balance entirely (for quick view)
  hideRunningBalance?: boolean;
  // Indicates the transaction date is in the future
  isFutureTransaction?: boolean;
  // Force split data to load even if transaction category isn't marked as split
  forceLoadSplits?: boolean;
  // Render flush inside a modal: drop the card chrome (border/ring/shadow/radius)
  // so the dialog is the single surface, and hide the expand/collapse toggle
  // (the modal is always expanded).
  isPoppedOut?: boolean;
  /** Mobile Tight: ledger-style one-line row (no Card chrome). */
  tight?: boolean;
}

export const MobileTransactionCard = React.memo(function MobileTransactionCard({
  transaction,
  isSelected,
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
  onSelectionChange,
  onCellCommit,
  hideAccountColumn = false,
  hideSecondaryAmounts = false,
  budgetId,
  forceExpand = false,
  readOnlyCategory = false,
  hideSelection = false,
  displayCategoryOverride,
  hideRunningBalance = false,
  isFutureTransaction = false,
  forceLoadSplits = false,
  isPoppedOut = false,
  tight = false,
}: MobileTransactionCardProps) {
  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const privacyMaskNumbers = useUiStore((state) => state.privacyMaskNumbers);

  const {
    isExpanded,
    toggleExpanded,
    splits,
    splitsLoading,
    editSplits,
    canSplitTransaction,
    showSplitSection,
    isClearingSplits,
    splitSaveDisabled,
    remainingAmount,
    parentSplitTarget,
    splitTarget,
    setSplitTarget,
    startEditSplits,
    cancelEditSplits,
    initEditSplitsFromExisting,
    addSplitLine,
    removeSplitLine,
    updateSplitLine,
    saveSplits,
    splitReceivedTarget,
    splitCategoryMode,
    splitSaveHint,
  } = useMobileTransactionCardState({
    transaction,
    budgetId,
    getPrimaryInflow,
    getPrimaryOutflow,
    forceExpand,
    forceLoadSplits,
    amountCurrency: transactionCurrencyDisplay === 'account' ? 'native' : 'converted',
  });

  const isCurrentlyPending = isPending && pendingId === transaction.ID;
  const isCategoryReadOnly = readOnlyCategory || hasReadOnlyTransferCategory(transaction);
  const hasUnsafeMoney = hasUnsafeTransactionMoney(transaction);

  // Projected recurring occurrences are read-only forecasts: render a compact
  // card with no selection, editing, or expansion.
  if (transaction.IsProjected) {
    const inflowValue = getPrimaryInflow(transaction) || 0;
    const outflowValue = getPrimaryOutflow(transaction) || 0;
    const isOutflow = outflowValue > 0;
    const amountValue = isOutflow ? outflowValue : inflowValue;
    if (tight) {
      return (
        <div
          id={`transaction-${transaction.ID}`}
          className={cn(
            'flex max-w-full items-start gap-2 border-b border-border/30 border-l-2 border-l-primary/40 bg-primary/5 px-2',
            TX_TIGHT_ROW_PY,
            isCurrentlyPending && 'opacity-70'
          )}
        >
          <RecurringIndicator className="mt-0.5 h-3 w-3 shrink-0" />
          <span className="min-w-0 flex-1 whitespace-normal break-words text-[0.6875rem] font-medium leading-snug">
            {transaction.Memo || transaction.Payee}
          </span>
          <span
            className={cn(
              'shrink-0 text-[0.6875rem] font-semibold tabular-nums',
              isOutflow ? 'text-destructive' : 'text-success'
            )}
          >
            {isOutflow ? '-' : '+'}
            {formatMaskedMilli(currentFormatter, Math.abs(amountValue), privacyMaskNumbers)}
          </span>
          {transaction.OccurrenceID ? (
            <RecurringOccurrenceActions
              occurrenceId={transaction.OccurrenceID}
              dueDate={transaction.Date}
              size="h-6 w-6"
              iconSize="h-3.5 w-3.5"
            />
          ) : null}
        </div>
      );
    }
    return (
      <Card
        id={`transaction-${transaction.ID}`}
        className="mb-1.5 max-w-full overflow-hidden border-primary/20 bg-primary/5"
      >
        <CardContent className="px-3 py-2 sm:px-4 sm:py-3 max-w-full overflow-hidden">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5">
                <RecurringIndicator className="h-3 w-3" />
                <span className="truncate text-sm font-medium">
                  {transaction.Memo || transaction.Payee}
                </span>
                {transaction.Date < getTodayISO() ? (
                  <Badge
                    variant="destructive"
                    className="shrink-0 text-[0.5625rem] uppercase tracking-wide"
                  >
                    <Trans>Overdue</Trans>
                  </Badge>
                ) : (
                  <Badge
                    variant="secondary"
                    className="shrink-0 text-[0.5625rem] uppercase tracking-wide"
                  >
                    <Trans>Projected</Trans>
                  </Badge>
                )}
              </div>
              <div className="truncate text-[0.6875rem] text-muted-foreground">
                {transaction.Date} ·{' '}
                {transaction.Category === 'Split' ? <Trans>Split</Trans> : transaction.Category}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <div
                className={`text-sm font-semibold tabular-nums ${
                  isOutflow ? 'text-destructive' : 'text-success'
                }`}
              >
                {isOutflow ? '-' : '+'}
                {formatMaskedMilli(currentFormatter, Math.abs(amountValue), privacyMaskNumbers)}
              </div>
              {transaction.OccurrenceID ? (
                <RecurringOccurrenceActions
                  occurrenceId={transaction.OccurrenceID}
                  dueDate={transaction.Date}
                  size="h-8 w-8"
                  iconSize="h-4 w-4"
                />
              ) : null}
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  const usePlainShell = isPoppedOut || tight;
  const cardClassName = isPoppedOut
    ? `gap-0 rounded-none border-0 bg-transparent dark:bg-transparent ring-0 shadow-none backdrop-blur-none py-0 max-w-full overflow-hidden${
        isCurrentlyPending ? ' opacity-70' : ''
      }`
    : tight
      ? cn(
          'max-w-full overflow-hidden border-b border-border/30',
          isCurrentlyPending && 'opacity-70',
          hasUnsafeMoney && 'bg-destructive/5'
        )
      : `mb-1.5 transition-all duration-200 ${
          isCurrentlyPending ? 'opacity-70' : ''
        } ${hasUnsafeMoney ? 'border-destructive/50 bg-destructive/5 ring-1 ring-destructive/20' : ''} max-w-full overflow-hidden`;
  const cardContentClassName = isPoppedOut
    ? 'p-0 max-w-full overflow-hidden'
    : tight
      ? cn('max-w-full overflow-hidden px-2', TX_TIGHT_ROW_PY)
      : 'px-3 py-2 sm:px-4 sm:py-3 max-w-full overflow-hidden';

  // When popped out (rendered flush inside a modal) drop the Card wrapper entirely. Themes
  // style [data-slot='card'] directly (e.g. paper's dashed border), and that selector outranks
  // the border-0/bg-transparent utilities — so the only reliable way to shed the chrome is to
  // not be a card. Plain divs keep the same layout while escaping those theme rules.
  // Tight uses the same plain shell so rows read as a ledger, not a card stack.
  const CardWrapper = (usePlainShell ? 'div' : Card) as React.ElementType;
  const CardContentWrapper = (usePlainShell ? 'div' : CardContent) as React.ElementType;

  return (
    <CardWrapper id={`transaction-${transaction.ID}`} className={cardClassName}>
      <CardContentWrapper className={cardContentClassName}>
        {/* Main Row - Always Visible */}
        <div className={cn('flex', tight ? 'items-start gap-0.5' : 'items-center gap-2')}>
          <TransactionCardHeader
            transaction={transaction}
            isSelected={isSelected}
            hideSelection={hideSelection}
            isFutureTransaction={isFutureTransaction}
            displayCategoryOverride={displayCategoryOverride}
            accountLocalizer={accountLocalizer}
            onSelectionChange={onSelectionChange}
            tight={tight}
          />

          <div
            className={cn(
              'flex flex-shrink-0 gap-0',
              tight ? 'items-start pt-0.5' : 'items-center'
            )}
          >
            <TransactionCardAmounts
              transaction={transaction}
              currentFormatter={currentFormatter}
              accountLocalizer={accountLocalizer}
              globalLocalizer={globalLocalizer}
              transactionCurrencyDisplay={transactionCurrencyDisplay}
              getPrimaryInflow={getPrimaryInflow}
              getPrimaryOutflow={getPrimaryOutflow}
              getSecondaryInflow={getSecondaryInflow}
              getSecondaryOutflow={getSecondaryOutflow}
              hideRunningBalance={hideRunningBalance || tight}
              hideSecondaryAmounts={hideSecondaryAmounts || tight}
              tight={tight}
              splits={splits}
              splitTotal={parentSplitTarget}
            />

            {!isPoppedOut && (
              <TransactionCardActions
                isExpanded={isExpanded}
                onToggleExpanded={toggleExpanded}
                tight={tight}
              />
            )}
          </div>
        </div>

        {/* Expanded Details Section */}
        {isExpanded && (
          <TransactionCardDetails
            transaction={transaction}
            budgetId={budgetId}
            selectedBudgetId={selectedBudget?.ID || 0}
            currentFormatter={currentFormatter}
            accountLocalizer={accountLocalizer}
            globalLocalizer={globalLocalizer}
            transactionCurrencyDisplay={transactionCurrencyDisplay}
            getPrimaryInflow={getPrimaryInflow}
            getPrimaryOutflow={getPrimaryOutflow}
            getSecondaryInflow={getSecondaryInflow}
            getSecondaryOutflow={getSecondaryOutflow}
            onCellCommit={onCellCommit}
            hideAccountColumn={hideAccountColumn}
            hideSecondaryAmounts={hideSecondaryAmounts}
            displayCategoryOverride={displayCategoryOverride}
            readOnlyCategory={isCategoryReadOnly}
            splits={splits}
            splitsLoading={splitsLoading}
            editSplits={editSplits}
            showSplitSection={showSplitSection}
            canSplitTransaction={canSplitTransaction}
            isClearingSplits={isClearingSplits}
            splitSaveDisabled={splitSaveDisabled}
            remainingAmount={remainingAmount}
            splitTarget={splitTarget}
            onSplitTargetChange={setSplitTarget}
            onStartSplit={startEditSplits}
            onCancelEditSplits={cancelEditSplits}
            onInitEditSplitsFromExisting={initEditSplitsFromExisting}
            onAddSplitLine={addSplitLine}
            onRemoveSplitLine={removeSplitLine}
            onUpdateSplitLine={updateSplitLine}
            onSaveSplits={saveSplits}
            splitReceivedTarget={splitReceivedTarget}
            splitCategoryMode={splitCategoryMode}
            splitSaveHint={splitSaveHint}
          />
        )}
      </CardContentWrapper>
    </CardWrapper>
  );
});
