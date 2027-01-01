import { Trans } from '@lingui/react/macro';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { Table } from '@shared/ui/table';
import { TEXT_SIZE_SCALE } from '@shared/lib/text-size/text-size';
import { useUiStore } from '@shared/store/useUiStore';
import { useRegisterKeyboard } from '@features/transactions/api/useRegisterKeyboard';
import type {
  TransactionSortColumn,
  TransactionSortState,
} from '@features/transactions/lib/transaction-sort';
import {
  moveColumn,
  TRANSACTION_COLUMNS,
  type TransactionColumnId,
} from '@features/transactions/lib/table-columns';
import { TransactionTableHeader } from './TransactionTableHeader';
import { TransactionTableBody } from './TransactionTableBody';
import { useColumnResize } from './useColumnResize';
import type {
  TransactionEditableColumn,
  TransactionEditorDirectories,
} from './transaction-editor-types';
import {
  COMPACT_TRANSACTION_ROW_HEIGHT,
  TRANSACTION_ROW_HEIGHT,
  useVirtualizedTransactionRows,
} from './useVirtualizedTransactionRows';
import { useTransactionViewportHeight } from './useTransactionViewportHeight';
import { InlineTransactionRow } from './InlineTransactionRow';

const transactionKey = (transaction: GetTransactionsByAccountRow) => transaction.ID;

export interface DesktopTransactionTableProps {
  transactions: GetTransactionsByAccountRow[];
  rowSelection: Record<string, boolean>;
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
  onSelectionChange: (
    rowId: string,
    checked: boolean,
    rangeIds?: string[],
    replaceSelection?: boolean
  ) => void;
  hideAccountColumn?: boolean;
  /** Hide secondary/original amount display. Used with forceBudgetCurrency. */
  hideSecondaryAmounts?: boolean;
  /** Show optional Balance column. */
  showBalanceColumn?: boolean;
  /** Show the Label column (on by default). */
  showLabelColumn?: boolean;
  /** Show optional Exchange Rate column (for foreign-currency accounts). */
  showExchangeRateColumn?: boolean;
  /** Show the Memo column (on by default; register column options). */
  showMemoColumn?: boolean;
  /** Show the Payee column (on by default; register column options). */
  showPayeeColumn?: boolean;
  /** Memos wrap onto several lines; rows grow to fit. */
  wrapMemo?: boolean;
  /** Order of the movable columns, hidden ones included. */
  columnOrder?: readonly TransactionColumnId[];
  /** Lets the headers be dragged into another order. */
  onColumnOrderChange?: (order: TransactionColumnId[]) => void;
  editorDirectories: TransactionEditorDirectories;
  budgetId: number;
  scrollResetKey: string;
  canLoadMore?: boolean;
  isLoadingMore?: boolean;
  onLoadMore?: () => Promise<unknown>;
  /** Denser rows (Appearance setting). */
  compact?: boolean;
  onClearSelection: () => void;
  /** Present while the inline add row is open. */
  inlineAdd?: {
    accountId?: number;
    onClose: () => void;
  };
  /** Active column sort; null = default (date) order. */
  sort?: TransactionSortState;
  onSortChange?: (column: TransactionSortColumn) => void;
  /** Controlled expanded split row IDs (used so the toolbar can expand/collapse all). */
  expandedSplitIds?: Set<number>;
  onExpandedSplitIdsChange?: React.Dispatch<React.SetStateAction<Set<number>>>;
}

export function DesktopTransactionTable({
  transactions,
  rowSelection,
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
  showBalanceColumn = false,
  showLabelColumn = true,
  showExchangeRateColumn = false,
  showMemoColumn = true,
  showPayeeColumn = true,
  wrapMemo = false,
  columnOrder = TRANSACTION_COLUMNS,
  onColumnOrderChange,
  editorDirectories,
  budgetId,
  scrollResetKey,
  canLoadMore = false,
  isLoadingMore = false,
  onLoadMore,
  compact = false,
  onClearSelection,
  inlineAdd,
  sort = null,
  onSortChange,
  expandedSplitIds: controlledExpandedSplitIds,
  onExpandedSplitIdsChange,
}: DesktopTransactionTableProps) {
  const textSize = useUiStore((state) => state.textSize);
  const [internalExpandedSplitIds, setInternalExpandedSplitIds] = useState<Set<number>>(
    () => new Set()
  );
  const expandedSplitIds = controlledExpandedSplitIds ?? internalExpandedSplitIds;
  const setExpandedSplitIds = onExpandedSplitIdsChange ?? setInternalExpandedSplitIds;
  const [editingSplitIds, setEditingSplitIds] = useState<Set<number>>(() => new Set());
  const [editingCell, setEditingCell] = useState<{
    transactionId: number;
    column: TransactionEditableColumn;
  } | null>(null);

  const handleActivateCell = useCallback(
    (transactionId: number, column: TransactionEditableColumn) => {
      setEditingCell({ transactionId, column });
    },
    []
  );
  const handleDeactivateCell = useCallback(() => setEditingCell(null), []);

  const columns = useMemo(() => {
    const hidden: Partial<Record<TransactionColumnId, boolean>> = {
      account: hideAccountColumn,
      memo: !showMemoColumn,
      payee: !showPayeeColumn,
      label: !showLabelColumn,
      exchangeRate: !showExchangeRateColumn,
      balance: !showBalanceColumn,
    };
    return columnOrder.filter((column) => !hidden[column]);
  }, [
    columnOrder,
    hideAccountColumn,
    showMemoColumn,
    showPayeeColumn,
    showLabelColumn,
    showExchangeRateColumn,
    showBalanceColumn,
  ]);
  const { columnWidths, handleResize, totalWidth } = useColumnResize(columns);

  const handleMoveColumn = useCallback(
    (column: TransactionColumnId, target: TransactionColumnId) =>
      onColumnOrderChange?.(moveColumn(columnOrder, column, target)),
    [columnOrder, onColumnOrderChange]
  );

  const {
    viewportRef,
    handleScroll,
    scrollToIndex,
    visibleItems,
    startIndex,
    topSpacerHeight,
    bottomSpacerHeight,
    endIndex,
  } = useVirtualizedTransactionRows(
    transactions,
    // Rows are h-16 / h-10 (rem), so they grow with the text size setting.
    (compact ? COMPACT_TRANSACTION_ROW_HEIGHT : TRANSACTION_ROW_HEIGHT) * TEXT_SIZE_SCALE[textSize],
    // Wrapped memos and expanded inline split rows make rows taller than base height: measure them.
    { dynamic: (wrapMemo && showMemoColumn) || expandedSplitIds.size > 0, getKey: transactionKey }
  );

  useTransactionViewportHeight(viewportRef, transactions.length > 0);

  // Opening an editor can itself trigger a browser scroll adjustment. Keep it
  // open while its row is rendered, but forget it once virtualization removes
  // the row so scrolling back cannot reopen an abandoned editor.
  if (
    editingCell &&
    !visibleItems.some((transaction) => transaction.ID === editingCell.transactionId)
  ) {
    setEditingCell(null);
  }

  useEffect(() => {
    if (!canLoadMore || isLoadingMore || endIndex < transactions.length - 20) return;
    void onLoadMore?.();
  }, [canLoadMore, endIndex, isLoadingMore, onLoadMore, transactions.length]);

  const transactionIds = useMemo(
    () => transactions.map((transaction) => transaction.ID.toString()),
    [transactions]
  );

  const selectedCount = useMemo(() => {
    return transactionIds.reduce(
      (count, id) => count + (rowSelection[id] || rowSelection[Number(id)] ? 1 : 0),
      0
    );
  }, [transactionIds, rowSelection]);

  const allRowsSelected = transactionIds.length > 0 && selectedCount === transactionIds.length;
  const someRowsSelected = selectedCount > 0 && !allRowsSelected;

  const handleToggleSelectAll = useCallback(
    (checked: boolean) => {
      if (transactionIds.length === 0) return;
      onSelectionChange(transactionIds[0], checked, transactionIds);
    },
    [onSelectionChange, transactionIds]
  );

  useEffect(() => {
    const frame = requestAnimationFrame(() => scrollToIndex(0));
    return () => cancelAnimationFrame(frame);
  }, [scrollResetKey, scrollToIndex]);

  useEffect(() => {
    const rawId = localStorage.getItem('selectedTransactionId');
    if (!rawId) return;
    const selectedId = Number.parseInt(rawId, 10);
    if (!Number.isFinite(selectedId)) return;
    const index = transactions.findIndex((transaction) => transaction.ID === selectedId);
    if (index < 0) return;
    const frame = requestAnimationFrame(() => scrollToIndex(index));
    return () => cancelAnimationFrame(frame);
  }, [scrollToIndex, transactions]);

  const scrollToRow = useCallback(
    (index: number) => {
      const row = transactions[index];
      const element = row ? document.getElementById(`transaction-${row.ID}`) : null;
      if (element) element.scrollIntoView({ block: 'nearest' });
      else scrollToIndex(index);
    },
    [transactions, scrollToIndex]
  );

  const { cursorId } = useRegisterKeyboard({
    enabled: !editingCell && !inlineAdd,
    transactions,
    rowSelection,
    onSelectionChange,
    onSelectAll: () => handleToggleSelectAll(true),
    onClearSelection,
    scrollToRow,
  });

  const isInlineAddOpen = !!inlineAdd;
  useEffect(() => {
    if (!isInlineAddOpen) return;
    const frame = requestAnimationFrame(() => scrollToIndex(0));
    return () => cancelAnimationFrame(frame);
  }, [isInlineAddOpen, scrollToIndex]);

  const handleSplitView = useCallback(
    (transaction: GetTransactionsByAccountRow) => {
      setExpandedSplitIds((prev) => {
        const next = new Set(prev);
        if (next.has(transaction.ID)) {
          next.delete(transaction.ID);
          setEditingSplitIds((editPrev) => {
            if (!editPrev.has(transaction.ID)) return editPrev;
            const editNext = new Set(editPrev);
            editNext.delete(transaction.ID);
            return editNext;
          });
        } else {
          next.add(transaction.ID);
        }
        return next;
      });
    },
    [setExpandedSplitIds]
  );

  const handleSplitCreate = useCallback(
    (transaction: GetTransactionsByAccountRow) => {
      setExpandedSplitIds((prev) => {
        const next = new Set(prev);
        next.add(transaction.ID);
        return next;
      });
      setEditingSplitIds((prev) => {
        const next = new Set(prev);
        next.add(transaction.ID);
        return next;
      });
    },
    [setExpandedSplitIds]
  );

  const handleSplitCollapse = useCallback(
    (transactionId: number) => {
      setExpandedSplitIds((prev) => {
        if (!prev.has(transactionId)) return prev;
        const next = new Set(prev);
        next.delete(transactionId);
        return next;
      });
      setEditingSplitIds((prev) => {
        if (!prev.has(transactionId)) return prev;
        const next = new Set(prev);
        next.delete(transactionId);
        return next;
      });
    },
    [setExpandedSplitIds]
  );

  const handleSplitExitEdit = useCallback((transactionId: number) => {
    setEditingSplitIds((prev) => {
      if (!prev.has(transactionId)) return prev;
      const next = new Set(prev);
      next.delete(transactionId);
      return next;
    });
  }, []);

  // Empty state
  if (transactions.length === 0 && !inlineAdd) {
    return (
      <div className="hidden sm:flex flex-col items-center justify-center py-16 border rounded-md border-dashed text-muted-foreground">
        <p className="text-lg font-medium mb-2">
          <Trans>No transactions found</Trans>
        </p>
        <p className="text-sm text-muted-foreground/80">
          <Trans>Adjust your filters or add a new transaction to get started.</Trans>
        </p>
      </div>
    );
  }

  return (
    <div className="hidden sm:flex flex-col gap-3">
      <div className="overflow-hidden rounded-md border bg-background">
        <Table
          containerRef={viewportRef}
          containerClassName="overflow-auto overscroll-contain"
          containerProps={{ onScroll: handleScroll }}
          style={{ minWidth: totalWidth, tableLayout: 'fixed' }}
        >
          <TransactionTableHeader
            columns={columns}
            onMoveColumn={onColumnOrderChange && handleMoveColumn}
            allPageRowsSelected={allRowsSelected}
            somePageRowsSelected={someRowsSelected}
            onToggleSelectPage={handleToggleSelectAll}
            columnWidths={columnWidths}
            onResize={handleResize}
            sort={sort}
            onSortChange={onSortChange}
          />
          <TransactionTableBody
            transactions={visibleItems}
            selectionTransactions={transactions}
            rowOffset={startIndex}
            topSpacerHeight={topSpacerHeight}
            bottomSpacerHeight={bottomSpacerHeight}
            rowSelection={rowSelection}
            isPending={isPending}
            pendingId={pendingId}
            budgetId={budgetId}
            columns={columns}
            hideSecondaryAmounts={hideSecondaryAmounts}
            hideRunningBalance={sort !== null}
            wrapMemo={wrapMemo}
            editorDirectories={editorDirectories}
            editingCell={editingCell}
            currentFormatter={currentFormatter}
            accountLocalizer={accountLocalizer}
            globalLocalizer={globalLocalizer}
            transactionCurrencyDisplay={transactionCurrencyDisplay}
            getPrimaryInflow={getPrimaryInflow}
            getPrimaryOutflow={getPrimaryOutflow}
            getSecondaryInflow={getSecondaryInflow}
            getSecondaryOutflow={getSecondaryOutflow}
            onCellCommit={onCellCommit}
            onSelectionChange={onSelectionChange}
            expandedSplitIds={expandedSplitIds}
            editingSplitIds={editingSplitIds}
            onSplitView={handleSplitView}
            onSplitCreate={handleSplitCreate}
            onSplitCollapse={handleSplitCollapse}
            onSplitExitEdit={handleSplitExitEdit}
            onActivateCell={handleActivateCell}
            onDeactivateCell={handleDeactivateCell}
            compact={compact}
            cursorId={cursorId}
            leadingRows={
              inlineAdd && (
                <InlineTransactionRow
                  budgetId={budgetId}
                  accountId={inlineAdd.accountId}
                  columns={columns}
                  editorDirectories={editorDirectories}
                  onClose={inlineAdd.onClose}
                />
              )
            }
          />
        </Table>
      </div>
    </div>
  );
}
