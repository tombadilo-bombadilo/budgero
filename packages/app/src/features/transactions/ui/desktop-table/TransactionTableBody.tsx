import { Trans } from '@lingui/react/macro';
import React, { useCallback, useRef } from 'react';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { TableBody } from '@shared/ui/table';
import {
  FIXED_COLUMN_COUNT,
  type TransactionColumnId,
} from '@features/transactions/lib/table-columns';
import { isFutureDate } from '@shared/lib/date-utils';
import { TransactionRow } from './TransactionRow';
import { InlineSplitRows, ProjectedSplitRows } from './InlineSplitRows';
import type {
  TransactionEditableColumn,
  TransactionEditorDirectories,
} from './transaction-editor-types';

interface TransactionTableBodyProps {
  transactions: GetTransactionsByAccountRow[];
  selectionTransactions?: GetTransactionsByAccountRow[];
  rowOffset?: number;
  topSpacerHeight?: number;
  bottomSpacerHeight?: number;
  rowSelection: Record<string, boolean>;
  isPending: boolean;
  pendingId?: number;
  budgetId: number;
  /** The movable columns to show, in order. */
  columns: readonly TransactionColumnId[];
  hideSecondaryAmounts?: boolean;
  /** A column sort is active: running balances read as nonsense out of date order. */
  hideRunningBalance?: boolean;
  /** Memos wrap onto several lines instead of being cut off. */
  wrapMemo?: boolean;
  editorDirectories: TransactionEditorDirectories;
  editingCell: { transactionId: number; column: TransactionEditableColumn } | null;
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
  onSelectionChange: (
    rowId: string,
    checked: boolean,
    rangeIds?: string[],
    replaceSelection?: boolean
  ) => void;
  expandedSplitIds?: ReadonlySet<number>;
  editingSplitIds?: ReadonlySet<number>;
  onSplitView: (transaction: GetTransactionsByAccountRow) => void;
  onSplitCreate: (transaction: GetTransactionsByAccountRow) => void;
  onSplitCollapse?: (transactionId: number) => void;
  onSplitExitEdit?: (transactionId: number) => void;
  onActivateCell: (transactionId: number, column: TransactionEditableColumn) => void;
  onDeactivateCell: () => void;
  /** Rendered above the transactions, e.g. the inline add row. */
  leadingRows?: React.ReactNode;
  compact?: boolean;
  /** ID of the row under the keyboard cursor. */
  cursorId?: number | null;
}

export const TransactionTableBody = React.memo(function TransactionTableBody({
  transactions,
  selectionTransactions = transactions,
  rowOffset = 0,
  topSpacerHeight = 0,
  bottomSpacerHeight = 0,
  rowSelection,
  isPending,
  pendingId,
  budgetId,
  columns,
  hideSecondaryAmounts = false,
  hideRunningBalance = false,
  wrapMemo = false,
  editorDirectories,
  editingCell,
  currentFormatter,
  accountLocalizer,
  globalLocalizer,
  transactionCurrencyDisplay,
  getPrimaryInflow,
  getPrimaryOutflow,
  getSecondaryInflow,
  getSecondaryOutflow,
  onCellCommit,
  onSelectionChange,
  expandedSplitIds,
  editingSplitIds,
  onSplitView,
  onSplitCreate,
  onSplitCollapse,
  onSplitExitEdit,
  onActivateCell,
  onDeactivateCell,
  leadingRows,
  compact = false,
  cursorId = null,
}: TransactionTableBodyProps) {
  const columnCount = columns.length + FIXED_COLUMN_COUNT;
  const lastSelectedIndexRef = useRef<number | null>(null);
  const shiftPressedRef = useRef(false);

  const handleCheckboxPointerDown = useCallback((e: { shiftKey: boolean }) => {
    shiftPressedRef.current = e.shiftKey;
  }, []);

  const handleCheckboxChange = useCallback(
    (transaction: GetTransactionsByAccountRow, rowIndex: number, shouldSelect: boolean) => {
      const idStr = transaction.ID.toString();
      const isShift = shiftPressedRef.current;
      shiftPressedRef.current = false;

      // A checkbox only toggles its own row (or a shift range); it never clears
      // rows ticked before.

      if (isShift && lastSelectedIndexRef.current !== null) {
        const start = Math.min(lastSelectedIndexRef.current, rowIndex);
        const end = Math.max(lastSelectedIndexRef.current, rowIndex);
        const rangeIds = selectionTransactions.slice(start, end + 1).map((t) => t.ID.toString());
        onSelectionChange(idStr, shouldSelect, rangeIds, false);
      } else {
        onSelectionChange(idStr, shouldSelect, undefined, false);
      }

      if (shouldSelect) {
        lastSelectedIndexRef.current = rowIndex;
      }
    },
    [selectionTransactions, onSelectionChange]
  );

  return (
    <TableBody>
      {leadingRows}
      {topSpacerHeight > 0 && (
        <tr aria-hidden="true">
          <td colSpan={columnCount} style={{ height: topSpacerHeight, padding: 0, border: 0 }}>
            <span className="sr-only">
              <Trans>Rows above the visible area</Trans>
            </span>
          </td>
        </tr>
      )}
      {transactions.map((transaction, rowIndex) => {
        const idStr = transaction.ID.toString();
        const isSelected = Boolean(rowSelection[idStr]);
        const isRowPending = isPending && pendingId === transaction.ID;

        const isSplitExpanded = Boolean(expandedSplitIds?.has(transaction.ID));
        const isSplitEditing = Boolean(editingSplitIds?.has(transaction.ID));

        return (
          <React.Fragment key={transaction.ID}>
            <TransactionRow
              transaction={transaction}
              compact={compact}
              isCursor={cursorId === transaction.ID}
              isSelected={isSelected}
              isRowPending={isRowPending}
              budgetId={budgetId}
              columns={columns}
              hideSecondaryAmounts={hideSecondaryAmounts}
              hideRunningBalance={hideRunningBalance}
              wrapMemo={wrapMemo}
              editorDirectories={editorDirectories}
              editingColumn={
                editingCell?.transactionId === transaction.ID ? editingCell.column : null
              }
              currentFormatter={currentFormatter}
              accountLocalizer={accountLocalizer}
              globalLocalizer={globalLocalizer}
              transactionCurrencyDisplay={transactionCurrencyDisplay}
              getPrimaryInflow={getPrimaryInflow}
              getPrimaryOutflow={getPrimaryOutflow}
              getSecondaryInflow={getSecondaryInflow}
              getSecondaryOutflow={getSecondaryOutflow}
              onCellCommit={onCellCommit}
              onCheckboxPointerDown={handleCheckboxPointerDown}
              rowIndex={rowOffset + rowIndex}
              onCheckboxChange={handleCheckboxChange}
              isSplitExpanded={isSplitExpanded}
              onSplitView={onSplitView}
              onSplitCreate={onSplitCreate}
              onActivateCell={onActivateCell}
              onDeactivateCell={onDeactivateCell}
            />
            {isSplitExpanded &&
              (transaction.IsProjected ? (
                <ProjectedSplitRows
                  transaction={transaction}
                  columns={columns}
                  editorDirectories={editorDirectories}
                  accountLocalizer={accountLocalizer}
                  budgetId={budgetId}
                  compact={compact}
                />
              ) : (
                <InlineSplitRows
                  transaction={transaction}
                  columns={columns}
                  startInEditMode={isSplitEditing}
                  readOnly={isFutureDate(transaction.Date)}
                  onCollapse={() => onSplitCollapse?.(transaction.ID)}
                  onExitEditMode={() => onSplitExitEdit?.(transaction.ID)}
                  currentFormatter={currentFormatter}
                  transactionCurrencyDisplay={transactionCurrencyDisplay}
                  getPrimaryInflow={getPrimaryInflow}
                  getPrimaryOutflow={getPrimaryOutflow}
                  budgetId={budgetId}
                  compact={compact}
                />
              ))}
          </React.Fragment>
        );
      })}
      {bottomSpacerHeight > 0 && (
        <tr aria-hidden="true">
          <td colSpan={columnCount} style={{ height: bottomSpacerHeight, padding: 0, border: 0 }}>
            <span className="sr-only">
              <Trans>Rows below the visible area</Trans>
            </span>
          </td>
        </tr>
      )}
    </TableBody>
  );
});
