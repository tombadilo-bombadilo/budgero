import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { formatExchangeRate } from '@entities/currency/lib/exchange-rate-format';
import { hasUnsafeTransactionMoney } from '@entities/transaction/lib/money-integrity';
import { validateTransactionExchangeRate } from '@features/transactions/lib/exchange-rate-validation';
import { getRunningBalance } from '@features/transactions/lib/running-balance';
import { hasTransferRate } from '@features/transactions/lib/split-transfer';
import type { TransactionColumnId } from '@features/transactions/lib/table-columns';
import {
  hasReadOnlyTransferCategory,
  splitPayeesLabel,
  transferHasOffBudgetLeg,
  transferPayeeLabel,
} from '@features/transactions/lib/transfer-category';
import { AccountSelectCell } from '@features/transactions/ui/cells/AccountSelectCell';
import { CategorySelectCell } from '@features/transactions/ui/cells/CategorySelectCell';
import { DatePickerCell } from '@features/transactions/ui/cells/DatePickerCell';
import { EditableCell } from '@features/transactions/ui/cells/EditableCell';
import { ExchangeRateCell } from '@features/transactions/ui/cells/ExchangeRateCell';
import { LabelSelectCell } from '@features/transactions/ui/cells/LabelSelectCell';
import { TimeInputCell } from '@features/transactions/ui/cells/TimeInputCell';
import { TransactionPayeeCell } from '@features/transactions/ui/cells/TransactionPayeeCell';
import { ClearedToggle } from '@features/transactions/ui/ClearedToggle';
import {
  RecurringIndicator,
  RecurringOccurrenceActions,
} from '@features/transactions/ui/RecurringOccurrenceActions';
import { SecondaryAmount } from '@features/transactions/ui/SecondaryAmount';
import { StatusIndicatorPopover } from '@features/transactions/ui/StatusIndicatorPopover';
import { TransactionLabelBadge } from '@features/transactions/ui/TransactionLabelBadge';
import { TransactionSelectionCheckbox } from '@features/transactions/ui/TransactionSelectionCheckbox';
import { TransferRateDialog } from '@features/transactions/ui/transfer-rate/TransferRateDialog';
import { Trans, useLingui } from '@lingui/react/macro';
import { useHideZeroAmountsEnabled } from '@shared/contexts/HideZeroAmountsContext';
import { useRegisterDisplay } from '@shared/contexts/RegisterDisplayContext';
import { asMilli } from '@shared/lib/currency/milli';
import { formatDateKey } from '@shared/lib/date-format';
import { getTodayISO, isFutureDate } from '@shared/lib/date-utils';
import { formatMaskedMilli } from '@shared/lib/privacy/mask-numbers';
import { cn } from '@shared/lib/utils';
import { useUiStore } from '@shared/store/useUiStore';
import { Badge } from '@shared/ui/badge';
import { Button } from '@shared/ui/button';
import { CalculatorCell } from '@shared/ui/calculator-cell';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import { TableCell, TableRow } from '@shared/ui/table';
import { ArrowLeftRight, ChevronDown, ChevronRight } from 'lucide-react';
import React from 'react';
import type {
  TransactionEditableColumn,
  TransactionEditorDirectories,
} from './transaction-editor-types';

interface CellDisplayButtonProps {
  value: React.ReactNode;
  title: string;
  onClick: () => void;
  className?: string;
  /** Wrap long text onto several lines (the row grows) instead of cutting it off. */
  wrap?: boolean;
}

/** Memo text that wraps: breaks long words and links too, so nothing spills into the next cell. */
const WRAPPED_TEXT = 'whitespace-normal break-words [overflow-wrap:anywhere]';

function CellDisplayButton({ value, title, onClick, className, wrap }: CellDisplayButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cn(
        'w-full min-w-0 rounded-md px-2 text-left text-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:text-sm',
        wrap ? `min-h-8 py-1.5 ${WRAPPED_TEXT}` : 'h-8 truncate',
        className
      )}
    >
      {value}
    </button>
  );
}

interface TransactionRowProps {
  transaction: GetTransactionsByAccountRow;
  /** Denser row (Appearance setting); drops the secondary-currency line. */
  compact?: boolean;
  /** Keyboard cursor is on this row. */
  isCursor?: boolean;
  isSelected: boolean;
  isRowPending: boolean;
  budgetId: number;
  /** The movable columns to show, in order. */
  columns: readonly TransactionColumnId[];
  hideSecondaryAmounts?: boolean;
  /** A column sort is active: show a dash instead of the running balance. */
  hideRunningBalance?: boolean;
  /** Memos wrap onto several lines instead of being cut off. */
  wrapMemo?: boolean;
  editorDirectories: TransactionEditorDirectories;
  editingColumn: TransactionEditableColumn | null;
  currentFormatter: Intl.NumberFormat;
  accountLocalizer: Intl.NumberFormat;
  globalLocalizer: Intl.NumberFormat;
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
  onCheckboxPointerDown: (e: { shiftKey: boolean; metaKey?: boolean; ctrlKey?: boolean }) => void;
  rowIndex: number;
  onCheckboxChange: (
    transaction: GetTransactionsByAccountRow,
    rowIndex: number,
    checked: boolean
  ) => void;
  isSplitExpanded?: boolean;
  onSplitView: (transaction: GetTransactionsByAccountRow) => void;
  onSplitCreate: (transaction: GetTransactionsByAccountRow) => void;
  onActivateCell: (transactionId: number, column: TransactionEditableColumn) => void;
  onDeactivateCell: () => void;
}

export const TransactionRow = React.memo(function TransactionRow({
  transaction,
  compact = false,
  isCursor = false,
  isSelected,
  isRowPending,
  budgetId,
  columns,
  hideSecondaryAmounts = false,
  hideRunningBalance = false,
  wrapMemo = false,
  editorDirectories,
  editingColumn,
  currentFormatter,
  accountLocalizer,
  globalLocalizer,
  transactionCurrencyDisplay,
  getPrimaryInflow,
  getPrimaryOutflow,
  getSecondaryInflow,
  getSecondaryOutflow,
  onCellCommit,
  onCheckboxPointerDown,
  rowIndex,
  onCheckboxChange,
  isSplitExpanded = false,
  onSplitView,
  onSplitCreate,
  onActivateCell,
  onDeactivateCell,
}: TransactionRowProps) {
  const { t } = useLingui();

  const privacyMaskNumbers = useUiStore((state) => state.privacyMaskNumbers);
  const hideZeroAmounts = useHideZeroAmountsEnabled();
  const { showTime } = useRegisterDisplay();
  const selectedAccount = useUiStore((state) => state.selectedAccount);
  const selectedBudget = useUiStore((state) => state.selectedBudget);
  // In account display mode the cell edits the NATIVE amount, whose storage
  // scale follows the account currency (crypto = sats, not milliunits).
  const editCurrencyCode =
    transactionCurrencyDisplay === 'account' ? (selectedAccount?.Currency ?? undefined) : undefined;
  // Row amounts and running balances are stored milliunits.
  const formatAmount = (formatter: Intl.NumberFormat, value: number) =>
    formatMaskedMilli(formatter, value, privacyMaskNumbers);

  const isFutureTransaction = isFutureDate(transaction.Date);
  const isSplitCategory = transaction.Category === 'Split';
  const hasAmount = getPrimaryInflow(transaction) !== 0 || getPrimaryOutflow(transaction) !== 0;
  // Transfers move money between your own accounts and cannot be split.
  const isTransfer = !!transaction.TransferID && transaction.TransferID.trim() !== '';
  const isTransferCategoryReadOnly = hasReadOnlyTransferCategory(transaction);
  const includeTransfersInCategoryPicker = transferHasOffBudgetLeg(transaction);
  // A transfer's other account, or a split's line payees, when it has no payee.
  const transferLabel = transferPayeeLabel(transaction) ?? splitPayeesLabel(transaction);
  const hasUnsafeMoney = hasUnsafeTransactionMoney(transaction);
  const activateCell = (column: TransactionEditableColumn) =>
    onActivateCell(transaction.ID, column);

  const renderBalanceCell = () => {
    if (hideRunningBalance) {
      return (
        <span
          className="text-muted-foreground cursor-help"
          title={t`Running balance is shown only in the default date order`}
        >
          —
        </span>
      );
    }
    const numValue = getRunningBalance(transaction, transactionCurrencyDisplay);
    if (numValue === null) {
      return <span className="text-muted-foreground">—</span>;
    }
    const isProjectedBalance = !!transaction.RunningBalanceProjected;
    return (
      <span
        className={cn(
          'block truncate',
          numValue < 0 ? 'text-destructive' : 'text-foreground',
          isProjectedBalance && 'italic opacity-70'
        )}
        title={
          isProjectedBalance
            ? t`Projected balance — includes scheduled recurring entries`
            : undefined
        }
      >
        {isProjectedBalance ? '≈ ' : ''}
        {formatAmount(currentFormatter, numValue)}
      </span>
    );
  };

  // Inflow and outflow cells are identical apart from color, column id, and
  // which amount accessors they read. Rendered via a closure (not a nested
  // component) so CalculatorCell keeps its editing state across re-renders.
  const renderAmountCell = (kind: 'inflow' | 'outflow') => {
    const isInflow = kind === 'inflow';
    const getPrimary = isInflow ? getPrimaryInflow : getPrimaryOutflow;
    const getSecondary = isInflow ? getSecondaryInflow : getSecondaryOutflow;
    const colorClass = isInflow ? 'text-success' : 'text-destructive';
    const amount = isInflow ? transaction.InflowConverted : transaction.OutflowConverted;
    const originalAmount = isInflow ? transaction.InflowNative : transaction.OutflowNative;
    const primaryValue = getPrimary(transaction) || 0;
    const displayValue =
      hideZeroAmounts && primaryValue === 0 ? '' : formatAmount(currentFormatter, primaryValue);

    return (
      <TableCell className="text-right font-mono text-xs">
        {isSplitCategory ? (
          // Split parents derive their amount from the sum of split lines, so the
          // value isn't independently editable (mirrors the mobile card, which
          // hides these cells for splits). Edit the amounts via "View splits".
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  'px-2 py-1 font-medium cursor-help rounded-md hover:bg-muted/40',
                  colorClass
                )}
              >
                {displayValue}
              </button>
            </PopoverTrigger>
            <PopoverContent sheet={false} className="w-60 text-sm">
              <p>
                <Trans>
                  This is the total of the split lines. To change it, click{' '}
                  <span className="font-medium">
                    <Trans>View splits</Trans>
                  </span>
                  .
                </Trans>
              </p>
            </PopoverContent>
          </Popover>
        ) : editingColumn === kind ? (
          <CalculatorCell
            value={asMilli(primaryValue)}
            currencyCode={editCurrencyCode}
            onCommit={(val) =>
              onCellCommit(transaction.ID, isInflow ? 'InflowConverted' : 'OutflowConverted', val)
            }
            zeroAsEmpty={hideZeroAmounts}
            formatter={(val) => currentFormatter.format(val)}
            displayFormatter={(val) => currentFormatter.format(val)}
            localizer={currentFormatter}
            inputAlign="right"
            className={cn('text-right font-medium', colorClass)}
            displayClassName={colorClass}
            inputClassName="text-right"
            useFormatterForDisplay
            autoFocus
            onEditingChange={(editing) => {
              if (!editing) onDeactivateCell();
            }}
          />
        ) : (
          <CellDisplayButton
            value={displayValue}
            title={t`Edit ${kind}`}
            onClick={() => activateCell(kind)}
            className={cn('text-right font-medium font-mono', colorClass)}
          />
        )}
        {!hideSecondaryAmounts && !compact && (
          <SecondaryAmount
            amount={amount}
            originalAmount={originalAmount}
            value={getSecondary(transaction)}
            transactionCurrencyDisplay={transactionCurrencyDisplay}
            accountLocalizer={accountLocalizer}
            globalLocalizer={globalLocalizer}
            approxPrefix="~ "
          />
        )}
      </TableCell>
    );
  };

  // Projected recurring occurrences are read-only forecasts, not records:
  // every cell renders as plain text and the row can't be selected or edited.
  if (transaction.IsProjected) {
    const inflowValue = getPrimaryInflow(transaction) || 0;
    const outflowValue = getPrimaryOutflow(transaction) || 0;
    const cells: Record<TransactionColumnId, () => React.ReactNode> = {
      date: () => (
        <TableCell>
          {/* The badge sits under the date: on one line it overflows the narrow
              date column into the next cell. */}
          <div className="flex min-w-0 flex-col items-start gap-0.5 px-2">
            <div className="flex items-center gap-1.5">
              <RecurringIndicator
                recurringTransactionId={transaction.RecurringTransactionID}
                budgetId={budgetId}
              />
              <span className="whitespace-nowrap text-xs xl:text-sm text-muted-foreground">
                {formatDateKey(transaction.Date)}
              </span>
            </div>
            {transaction.Date < getTodayISO() && (
              <Badge
                variant="destructive"
                className="px-1.5 py-0 text-[0.5625rem] leading-tight uppercase"
              >
                <Trans>Overdue</Trans>
              </Badge>
            )}
          </div>
        </TableCell>
      ),
      memo: () => (
        <TableCell className="max-w-[220px] overflow-hidden">
          <span
            className={cn(
              'block w-full px-2 text-xs xl:text-sm',
              wrapMemo ? WRAPPED_TEXT : 'truncate'
            )}
            title={transaction.Memo || undefined}
          >
            {transaction.Memo}
          </span>
        </TableCell>
      ),
      account: () => (
        <TableCell className="max-w-[200px] overflow-hidden">
          <span
            className="block w-full truncate px-2 text-xs xl:text-sm"
            title={transaction.Account || undefined}
          >
            {transaction.Account}
          </span>
        </TableCell>
      ),
      payee: () => {
        const payeeText = transaction.Payee || transferLabel;
        return (
          <TableCell className="max-w-[200px] overflow-hidden">
            <span
              className="block w-full truncate px-2 text-xs xl:text-sm"
              title={payeeText || undefined}
            >
              {payeeText}
            </span>
          </TableCell>
        );
      },
      label: () => (
        <TableCell className="max-w-[180px] overflow-hidden">
          <span className="block w-full truncate px-2 text-xs text-muted-foreground">—</span>
        </TableCell>
      ),
      category: () => (
        <TableCell className="max-w-[240px] overflow-hidden">
          {isSplitCategory ? (
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">
                <Trans>Split</Trans>
              </Badge>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
                aria-expanded={isSplitExpanded}
                onClick={(e) => {
                  e.stopPropagation();
                  onSplitView(transaction);
                }}
              >
                {isSplitExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {isSplitExpanded ? <Trans>Hide splits</Trans> : <Trans>Show splits</Trans>}
              </Button>
            </div>
          ) : (
            <span
              className="block w-full truncate px-2 text-xs xl:text-sm"
              title={transaction.Category || undefined}
            >
              {transaction.Category}
            </span>
          )}
        </TableCell>
      ),
      inflow: () => (
        <TableCell className="text-right font-mono text-xs">
          {inflowValue !== 0 && (
            <span className="px-2 py-1 font-medium text-success/80">
              {formatAmount(currentFormatter, inflowValue)}
            </span>
          )}
        </TableCell>
      ),
      outflow: () => (
        <TableCell className="text-right font-mono text-xs">
          {outflowValue !== 0 && (
            <span className="px-2 py-1 font-medium text-destructive/80">
              {formatAmount(currentFormatter, outflowValue)}
            </span>
          )}
        </TableCell>
      ),
      exchangeRate: () => <TableCell />,
      balance: () => (
        <TableCell className="overflow-hidden text-right font-mono text-xs">
          {renderBalanceCell()}
        </TableCell>
      ),
    };
    return (
      <TableRow
        id={`transaction-${transaction.ID}`}
        data-row-key={transaction.ID}
        data-cursor={isCursor || undefined}
        className={cn(
          compact ? 'h-10 [&>td]:py-0.5' : 'h-16',
          'bg-primary/[0.04]',
          isCursor && 'outline outline-2 -outline-offset-2 outline-primary/60'
        )}
      >
        <TableCell className="sticky left-0 z-10 bg-background px-0 text-center select-none">
          <div className="flex items-center justify-center">
            <TransactionSelectionCheckbox
              fillCell
              disabled
              aria-label={t`Projected transactions cannot be selected`}
            />
          </div>
        </TableCell>
        {columns.map((column) => (
          <React.Fragment key={column}>{cells[column]()}</React.Fragment>
        ))}
        <TableCell className="px-1">
          <div className="flex items-center justify-center gap-2">
            {transaction.OccurrenceID ? (
              <RecurringOccurrenceActions
                occurrenceId={transaction.OccurrenceID}
                dueDate={transaction.Date}
              />
            ) : (
              <StatusIndicatorPopover status="projected" contentWidth="w-64" />
            )}
          </div>
        </TableCell>
      </TableRow>
    );
  }

  const cells: Record<TransactionColumnId, () => React.ReactNode> = {
    // The date, with the optional time of day under it.
    date: () => (
      <TableCell>
        {editingColumn === 'date' ? (
          <DatePickerCell
            value={transaction.Date}
            onCommit={(newVal) => onCellCommit(transaction.ID, 'Date', newVal)}
            defaultOpen
            onOpenChange={(open) => {
              if (!open) onDeactivateCell();
            }}
          />
        ) : editingColumn === 'time' ? (
          <TimeInputCell
            value={transaction.Time}
            onCommit={(newVal) => onCellCommit(transaction.ID, 'Time', newVal)}
            className="h-8 w-full text-xs xl:text-sm"
            autoFocus
            onDone={onDeactivateCell}
          />
        ) : showTime ? (
          <div className="flex min-w-0 flex-col items-start">
            <CellDisplayButton
              value={formatDateKey(transaction.Date)}
              title={t`Edit date`}
              onClick={() => activateCell('date')}
              className={compact ? 'h-5' : 'h-7'}
            />
            <CellDisplayButton
              value={transaction.Time || '--:--'}
              title={transaction.Time ? t`Edit time` : t`Add a time`}
              onClick={() => activateCell('time')}
              className={cn(
                'text-[11px] text-muted-foreground xl:text-xs',
                compact ? 'h-4 leading-none' : 'h-5',
                !transaction.Time && 'opacity-60'
              )}
            />
          </div>
        ) : (
          <CellDisplayButton
            value={formatDateKey(transaction.Date)}
            title={t`Edit date`}
            onClick={() => activateCell('date')}
          />
        )}
      </TableCell>
    ),
    memo: () => (
      <TableCell className="max-w-[220px]">
        {editingColumn === 'memo' ? (
          <EditableCell
            value={transaction.Memo || ''}
            onCommit={(newVal) => onCellCommit(transaction.ID, 'Memo', newVal)}
            inputClassName="h-8 text-xs xl:text-sm"
            autoFocus
            onEditingChange={(editing) => {
              if (!editing) onDeactivateCell();
            }}
          />
        ) : (
          <CellDisplayButton
            value={transaction.Memo || '—'}
            title={transaction.Memo || t`Edit memo`}
            onClick={() => activateCell('memo')}
            wrap={wrapMemo}
          />
        )}
      </TableCell>
    ),
    account: () => (
      <TableCell className="max-w-[200px]">
        {editingColumn === 'account' ? (
          <AccountSelectCell
            accountName={transaction.Account}
            accounts={editorDirectories.accounts}
            onCommit={(newVal) => onCellCommit(transaction.ID, 'AccountID', newVal)}
            triggerClassName="h-8 w-full truncate px-2 text-xs xl:text-sm"
            defaultOpen
            onOpenChange={(open) => {
              if (!open) onDeactivateCell();
            }}
          />
        ) : (
          <CellDisplayButton
            value={transaction.Account || '—'}
            title={transaction.Account || t`Edit account`}
            onClick={() => activateCell('account')}
          />
        )}
      </TableCell>
    ),
    payee: () => (
      <TableCell className="max-w-[200px]">
        {editingColumn === 'payee' ? (
          <TransactionPayeeCell
            budgetId={budgetId}
            transaction={transaction}
            accounts={editorDirectories.accounts}
            payees={editorDirectories.payees}
            onCommit={(newVal) => onCellCommit(transaction.ID, 'Payee', newVal)}
            triggerClassName="h-8 text-xs xl:text-sm px-2 truncate"
            defaultOpen
            onOpenChange={(open) => {
              if (!open) onDeactivateCell();
            }}
          />
        ) : (
          <CellDisplayButton
            value={transaction.Payee || transferLabel || '—'}
            title={transaction.Payee || transferLabel || t`Edit payee`}
            onClick={() => activateCell('payee')}
            className={transferLabel ? 'text-muted-foreground' : undefined}
          />
        )}
      </TableCell>
    ),
    label: () => (
      <TableCell className="max-w-[180px]">
        {editingColumn === 'label' ? (
          <LabelSelectCell
            budgetId={budgetId}
            value={transaction.LabelID ?? null}
            labels={editorDirectories.labels}
            onCommit={(newVal) => onCellCommit(transaction.ID, 'LabelID', newVal)}
            triggerClassName="h-8 text-xs xl:text-sm px-2.5 truncate w-full rounded-full border-border/70 bg-muted/25 hover:bg-muted/45"
            defaultOpen
            onOpenChange={(open) => {
              if (!open) onDeactivateCell();
            }}
          />
        ) : (
          <CellDisplayButton
            value={
              transaction.Label ? (
                <TransactionLabelBadge label={transaction.Label} color={transaction.LabelColor} />
              ) : (
                'No label'
              )
            }
            title={transaction.Label || t`Edit label`}
            onClick={() => activateCell('label')}
            className={cn(
              transaction.Label && 'flex items-center',
              !transaction.Label && 'text-muted-foreground'
            )}
          />
        )}
      </TableCell>
    ),
    category: () => (
      <TableCell className="max-w-[240px] overflow-hidden">
        {isSplitCategory ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              <Trans>Split</Trans>
            </Badge>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              aria-expanded={isSplitExpanded}
              onClick={(e) => {
                e.stopPropagation();
                onSplitView(transaction);
              }}
            >
              {isSplitExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {isSplitExpanded ? <Trans>Hide splits</Trans> : <Trans>Show splits</Trans>}
            </Button>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-2 overflow-hidden">
            <div className="min-w-0 flex-1 overflow-hidden text-xs [&>div]:min-w-0 [&>div]:w-full xl:text-sm">
              {isTransferCategoryReadOnly ? (
                <div
                  className="h-8 min-w-0 w-full truncate rounded-md bg-muted/30 px-2 py-1.5 text-muted-foreground"
                  title={t`Category is set automatically for on-budget transfers`}
                >
                  {transaction.Category || t`Transfers`}
                </div>
              ) : editingColumn === 'category' ? (
                <CategorySelectCell
                  budgetId={budgetId}
                  categoryID={transaction.CategoryID || 0}
                  categories={editorDirectories.categories}
                  categoryGroups={editorDirectories.categoryGroups}
                  monthlyRows={editorDirectories.monthlyRows}
                  readyToAssignAmount={editorDirectories.readyToAssignAmount}
                  onCommit={(newVal) => onCellCommit(transaction.ID, 'CategoryID', newVal)}
                  triggerClassName="h-8 min-w-0 w-full max-w-full overflow-hidden px-2 text-xs xl:text-sm"
                  defaultOpen
                  onOpenChange={(open) => {
                    if (!open) onDeactivateCell();
                  }}
                  includeTransfers={includeTransfersInCategoryPicker}
                />
              ) : (
                <CellDisplayButton
                  value={transaction.Category || 'Uncategorized'}
                  title={transaction.Category || t`Edit category`}
                  onClick={() => activateCell('category')}
                />
              )}
            </div>
            {hasAmount && !isTransfer && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs shrink-0"
                onClick={(e) => {
                  e.stopPropagation();
                  onSplitCreate(transaction);
                }}
              >
                <Trans>Split</Trans>
              </Button>
            )}
            {isTransfer && hasTransferRate(transaction.TransferID) && (
              <TransferRateDialog transferId={transaction.TransferID} compact />
            )}
          </div>
        )}
      </TableCell>
    ),
    inflow: () => renderAmountCell('inflow'),
    outflow: () => renderAmountCell('outflow'),
    exchangeRate: () => (
      <TableCell className="text-right font-mono text-xs">
        <div className="flex items-center justify-end gap-1">
          {/* Rates are dimensionless decimals — edited outside the milliunit CalculatorCell */}
          {editingColumn === 'exchangeRate' ? (
            <ExchangeRateCell
              value={transaction.ExchangeRate || 0}
              onCommit={(val) => onCellCommit(transaction.ID, 'ExchangeRate', val)}
              validateRate={(rate) =>
                selectedAccount?.Currency && selectedBudget?.DisplayCurrency
                  ? validateTransactionExchangeRate(
                      rate,
                      transaction,
                      selectedAccount.Currency,
                      selectedBudget.DisplayCurrency
                    )
                  : null
              }
              inputClassName="h-8 text-right text-xs"
              autoFocus
              onEditingChange={(editing) => {
                if (!editing) onDeactivateCell();
              }}
            />
          ) : (
            <CellDisplayButton
              value={formatExchangeRate(transaction.ExchangeRate || 0)}
              title={t`Edit budget rate${selectedAccount?.Currency && selectedBudget?.DisplayCurrency ? `: 1 ${selectedAccount.Currency} in ${selectedBudget.DisplayCurrency}` : ''}`}
              onClick={() => activateCell('exchangeRate')}
              className="text-right font-mono text-muted-foreground"
            />
          )}
          {!!transaction.ExchangeRateOverride && (
            <ArrowLeftRight className="h-3 w-3 text-primary shrink-0" />
          )}
        </div>
      </TableCell>
    ),
    balance: () => (
      <TableCell className="overflow-hidden text-right font-mono text-xs">
        {renderBalanceCell()}
      </TableCell>
    ),
  };

  return (
    <TableRow
      id={`transaction-${transaction.ID}`}
      data-row-key={transaction.ID}
      data-cursor={isCursor || undefined}
      className={cn(
        compact ? 'h-10 [&>td]:py-0.5' : 'h-16',
        isCursor && 'outline outline-2 -outline-offset-2 outline-primary/60',
        hasUnsafeMoney && 'bg-destructive/10 ring-1 ring-inset ring-destructive/30',
        isRowPending && 'opacity-70',
        isSelected && 'bg-primary/5 data-[state=selected]:bg-primary/5'
      )}
    >
      {/* Checkbox */}
      <TableCell
        className={cn(
          'sticky left-0 z-10 bg-background px-0 text-center select-none',
          isSelected && 'bg-primary/5'
        )}
      >
        <div className="flex items-center justify-center">
          <TransactionSelectionCheckbox
            fillCell
            checked={isSelected}
            onPointerDown={onCheckboxPointerDown}
            onCheckedChange={(checked) => onCheckboxChange(transaction, rowIndex, checked === true)}
            aria-label={`Select transaction ${transaction.Memo || transaction.ID}`}
          />
        </div>
      </TableCell>

      {columns.map((column) => (
        <React.Fragment key={column}>{cells[column]()}</React.Fragment>
      ))}

      {/* Status */}
      <TableCell className="px-1">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
          <div className="flex justify-end">
            {transaction.RecurringTransactionID !== undefined && (
              <RecurringIndicator
                recurringTransactionId={transaction.RecurringTransactionID}
                budgetId={budgetId}
              />
            )}
          </div>
          <div className="flex justify-center">
            {transaction.Reconciled == true ? (
              <StatusIndicatorPopover status="reconciled" />
            ) : (
              transaction.Cleared !== undefined && (
                <ClearedToggle
                  transactionId={transaction.ID}
                  cleared={Boolean(transaction.Cleared)}
                />
              )
            )}
          </div>
          <div className="flex justify-start">
            {isFutureTransaction && <StatusIndicatorPopover status="future" />}
          </div>
        </div>
      </TableCell>
    </TableRow>
  );
});
