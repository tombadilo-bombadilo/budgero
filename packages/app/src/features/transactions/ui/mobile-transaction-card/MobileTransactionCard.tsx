import { Trans } from '@lingui/react/macro';
import { getTodayISO } from '@shared/lib/date-utils';
import {
  RecurringIndicator,
  RecurringOccurrenceActions,
} from '@features/transactions/ui/RecurringOccurrenceActions';
import React from 'react';
import { cn } from '@shared/lib/utils';
import { Badge } from '@shared/ui/badge';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { useUiStore } from '@shared/store/useUiStore';
import { formatMaskedMilli } from '@shared/lib/privacy/mask-numbers';
import { hasReadOnlyTransferCategory } from '@features/transactions/lib/transfer-category';
import { hasUnsafeTransactionMoney } from '@entities/transaction/lib/money-integrity';
import { formatDateKey } from '@shared/lib/date-format';
import { useMobileTransactionCardState } from './useMobileTransactionCardState';
import { TransactionCardHeader } from './TransactionCardHeader';
import { TransactionCardAmounts } from './TransactionCardAmounts';
import { TransactionCardActions } from './TransactionCardActions';
import { TransactionCardDetails } from './TransactionCardDetails';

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
    splitLoans,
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
    return (
      <div id={`transaction-${transaction.ID}`} className="border-b border-border/50 bg-primary/5">
        <div className="px-3 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5">
                <RecurringIndicator
                  className="h-3 w-3"
                  recurringTransactionId={transaction.RecurringTransactionID}
                />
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
                {formatDateKey(transaction.Date)} ·{' '}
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
        </div>
      </div>
    );
  }

  return (
    <div
      id={`transaction-${transaction.ID}`}
      className={cn(
        'max-w-full overflow-hidden motion-safe:transition-colors',
        !isPoppedOut && 'border-b border-border/50 px-3 py-2.5',
        !isPoppedOut && isSelected && 'bg-primary/10',
        !isPoppedOut && hasUnsafeMoney && 'bg-destructive/5 ring-1 ring-inset ring-destructive/30',
        isCurrentlyPending && 'opacity-70'
      )}
    >
      {/* Main Row - Always Visible */}
      <div className="flex items-center gap-2">
        <TransactionCardHeader
          transaction={transaction}
          isSelected={isSelected}
          groupedByDate={!isPoppedOut}
          hideSelection={hideSelection}
          isFutureTransaction={isFutureTransaction}
          displayCategoryOverride={displayCategoryOverride}
          accountLocalizer={accountLocalizer}
          onSelectionChange={onSelectionChange}
        />

        <div className="flex min-w-0 max-w-[55%] items-center gap-1">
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
            hideRunningBalance={hideRunningBalance}
            hideSecondaryAmounts={hideSecondaryAmounts}
            splits={splits}
            splitTotal={parentSplitTarget}
          />

          {!isPoppedOut && (
            <TransactionCardActions isExpanded={isExpanded} onToggleExpanded={toggleExpanded} />
          )}
        </div>
      </div>

      {/* Expanded Details Section */}
      {isExpanded && (
        <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 duration-200">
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
            splitLoans={splitLoans}
            splitSaveHint={splitSaveHint}
          />
        </div>
      )}
    </div>
  );
});
