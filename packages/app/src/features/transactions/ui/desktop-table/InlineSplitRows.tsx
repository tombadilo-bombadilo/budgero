import { Trans, useLingui } from '@lingui/react/macro';
import React, { useState, useMemo, useCallback } from 'react';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import {
  useTransactionSplits,
  useSaveSplits,
  useClearSplits,
} from '@entities/transaction/api/useTransactions';
import { useRecurringTemplates } from '@entities/recurring/api/useRecurringTransactions';
import { Button } from '@shared/ui/button';
import { CalculatorCell } from '@shared/ui/calculator-cell';
import { TableCell, TableRow } from '@shared/ui/table';
import { SearchableCategorySelect } from '@features/category-management/ui/SearchableCategorySelect';
import { SplitLinePayeeCell } from '@features/transactions/ui/cells/SplitLinePayeeCell';
import { EditableCell } from '@features/transactions/ui/cells/EditableCell';
import {
  FIXED_COLUMN_COUNT,
  type TransactionColumnId,
} from '@features/transactions/lib/table-columns';
import { CornerDownRight, Plus, Trash2 } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { asMilli, formatMilli } from '@shared/lib/currency/milli';
import { withEditPrecision } from '@shared/lib/number-format';
import { getRuntime } from '@shared/runtime/global';
import { toastError } from '@shared/lib/errors';
import { loanLineOf, loansPaidByLines } from '@features/transactions/lib/loan-lines';
import type { TransactionEditorDirectories } from './transaction-editor-types';
import {
  type SplitLike,
  type EditableSplit,
  editableSplitReceived,
  toEditableSplit,
  getSplitCategoryLabel,
} from './table-utils';
import { SplitMemoText } from './SplitMemoText';
import { splitLinePayeeLabel } from '../../lib/transfer-category';
import { confirmClearSplits, confirmSplitSave } from '../reconciled-edit/reconciled-edit-confirm';
import { followEnteredReceived } from '../../lib/split-transfer';
import {
  isOneSidedSplitLine,
  prepareSplitLines,
  splitLinesNet,
  splitLineTransfers,
  splitParentTotalChange,
} from '../../lib/split-edit';
import { useSplitParentAccount } from '../split-transfer/useSplitParentAccount';
import { useAutoReceivedSplitAmounts } from '../split-transfer/useAutoReceivedAmounts';
import {
  SplitReceivedAmount,
  SplitTransferCategoryLocked,
} from '../split-transfer/SplitTransferFields';

type SplitEditableColumn = 'category' | 'payee' | 'memo' | 'inflow' | 'outflow';

interface CellDisplayButtonProps {
  value: React.ReactNode;
  title: string;
  onClick: () => void;
  className?: string;
}

function SplitCellDisplayButton({ value, title, onClick, className }: CellDisplayButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cn(
        'h-8 w-full min-w-0 truncate rounded-md px-2 text-left text-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:text-sm',
        className
      )}
    >
      {value}
    </button>
  );
}

export interface InlineSplitRowsProps {
  transaction: GetTransactionsByAccountRow;
  columns: readonly TransactionColumnId[];
  startInEditMode?: boolean;
  readOnly?: boolean;
  onCollapse: () => void;
  onExitEditMode?: () => void;
  currentFormatter: Intl.NumberFormat;
  transactionCurrencyDisplay: 'budget' | 'account';
  getPrimaryInflow: (transaction: GetTransactionsByAccountRow) => number;
  getPrimaryOutflow: (transaction: GetTransactionsByAccountRow) => number;
  budgetId: number;
  compact?: boolean;
}

export function InlineSplitRows({
  transaction,
  columns,
  readOnly = false,
  onCollapse,
  onExitEditMode,
  currentFormatter,
  transactionCurrencyDisplay,
  getPrimaryInflow,
  getPrimaryOutflow,
  budgetId,
  compact = false,
}: InlineSplitRowsProps) {
  const { t } = useLingui();
  const columnCount = columns.length + FIXED_COLUMN_COUNT;
  const rowKey = String(transaction.ID);
  const transactionId = transaction.ID;

  // Edit surfaces must show real cents even under a zero-decimal display format.
  const editFormatter = withEditPrecision(currentFormatter);
  const amountCurrency = transactionCurrencyDisplay === 'account' ? 'native' : 'converted';
  const { data: splits = [], isLoading } = useTransactionSplits(transactionId);
  const saveSplits = useSaveSplits();
  const clearSplits = useClearSplits();
  const { accounts, ownAccount } = useSplitParentAccount(budgetId, transaction);
  const transfers = splitLineTransfers(accounts, ownAccount);
  const { receivedTarget, receivedOf, missingReceived } = transfers;
  const categoryMode = (line: unknown) => transfers.categoryMode(line as EditableSplit);

  const createLineId = useCallback(
    () =>
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    []
  );

  // Draft lines only exist while an edit is pending auto-save (e.g. a newly
  // added blank line or missing cross-currency received amount).
  const [draftLines, setDraftLines] = useState<EditableSplit[] | null>(null);
  const [editingCell, setEditingCell] = useState<{
    lineId: string;
    column: SplitEditableColumn;
  } | null>(null);

  const baseEditableLines = useMemo(
    () =>
      splits.map((split, idx) => {
        const editable = toEditableSplit(split as SplitLike, idx, amountCurrency);
        return {
          ...editable,
          id: editable.id || `split-${transactionId}-${idx}`,
        };
      }),
    [splits, amountCurrency, transactionId]
  );

  const lines = draftLines ?? baseEditableLines;

  useAutoReceivedSplitAmounts({
    lines: draftLines,
    setLines: setDraftLines,
    accounts,
    ownAccount,
    amountCurrency,
    date: String(transaction.Date).slice(0, 10),
    budgetId,
  });

  const loans = useMemo(
    () =>
      loansPaidByLines(
        lines.map(loanLineOf),
        ownAccount,
        accounts,
        baseEditableLines.map(loanLineOf)
      ),
    [lines, ownAccount, accounts, baseEditableLines]
  );

  const parentNet = useMemo(
    () => getPrimaryInflow(transaction) - getPrimaryOutflow(transaction),
    [transaction, getPrimaryInflow, getPrimaryOutflow]
  );
  const draftNet = splitLinesNet(lines);
  const hasExistingSplits = splits.length > 0;
  const missingHint = missingReceived(lines);
  const isDirty = draftLines !== null;
  const remaining = parentNet - draftNet;

  const commitLines = async (nextLines: EditableSplit[]) => {
    if (nextLines.length === 0) {
      if (hasExistingSplits) {
        if (!(await confirmClearSplits(getRuntime()?.services(), transaction.ID))) return;
        await clearSplits.mutateAsync({ transactionId: transaction.ID });
      }
      setDraftLines(null);
      setEditingCell(null);
      onExitEditMode?.();
      onCollapse();
      return;
    }

    const nextNet = splitLinesNet(nextLines);
    const isValid =
      nextLines.every(isOneSidedSplitLine) && !missingReceived(nextLines) && nextNet !== 0;

    if (!isValid) {
      // Keep the incomplete draft inline until the remaining line(s) are filled in.
      setDraftLines(nextLines);
      return;
    }

    const total = splitParentTotalChange(transaction, amountCurrency, nextNet);
    const prepared = prepareSplitLines(nextLines, { categoryMode, receivedOf });
    let confirmed: boolean;
    try {
      confirmed = await confirmSplitSave(
        getRuntime()?.services(),
        transaction.ID,
        total,
        amountCurrency,
        prepared
      );
    } catch (error) {
      toastError(t`Failed to save split transaction`, error);
      setDraftLines(nextLines);
      return;
    }
    if (!confirmed) {
      setDraftLines(null);
      return;
    }
    try {
      await saveSplits.mutateAsync({
        transactionId: transaction.ID,
        splits: prepared,
        amountCurrency,
        total,
      });
      setDraftLines(null);
      onExitEditMode?.();
    } catch (error) {
      toastError(t`Failed to save split transaction`, error);
      setDraftLines(nextLines);
    }
  };

  const handleAddSplit = () => {
    const newId = createLineId();
    const nextLines: EditableSplit[] = [
      ...lines,
      {
        id: newId,
        category_id: null,
        transfer_account_id: null,
        memo: '',
        payee: '',
        inflow: 0,
        outflow: 0,
      },
    ];
    setDraftLines(nextLines);
    setEditingCell({ lineId: newId, column: 'category' });
  };

  const handleUpdateSplit = (id: string, patch: Partial<Omit<EditableSplit, 'id'>>) => {
    const nextLines = lines.map((line) =>
      line.id === id
        ? followEnteredReceived(line, { ...line, ...patch }, editableSplitReceived())
        : line
    );
    void commitLines(nextLines);
  };

  const handleRemoveSplit = (id: string) => {
    const nextLines = lines.filter((line) => line.id !== id);
    if (editingCell?.lineId === id) setEditingCell(null);
    void commitLines(nextLines);
  };

  const renderSplitCell = (
    column: TransactionColumnId,
    line: EditableSplit,
    rawSplit: SplitLike & Record<string, unknown>,
    idx: number
  ) => {
    const isEditing = (col: SplitEditableColumn) =>
      !readOnly && editingCell?.lineId === line.id && editingCell?.column === col;

    switch (column) {
      case 'category':
        return (
          <TableCell className="max-w-0 overflow-hidden text-xs xl:text-sm">
            {categoryMode(line) === 'transfer-locked' ? (
              <SplitTransferCategoryLocked budgetId={budgetId} loan={loans[idx]} />
            ) : isEditing('category') ? (
              <div className="w-full min-w-0 max-w-full overflow-hidden [&>*]:w-full [&>*]:min-w-0">
                <SearchableCategorySelect
                  budgetId={budgetId}
                  selectedCategoryId={line.category_id ?? null}
                  onCategorySelect={(categoryId) => {
                    handleUpdateSplit(line.id, {
                      category_id: categoryId,
                      ...(categoryMode(line) === 'transfer-optional'
                        ? {}
                        : { transfer_account_id: null }),
                    });
                    setEditingCell(null);
                  }}
                  includeTransfers={categoryMode(line) === 'transfer-optional'}
                  placeholder={
                    line.transfer_account_id ? t`No category (transfer)` : t`Choose category`
                  }
                  triggerClassName="h-8 min-w-0 w-full truncate text-left text-xs xl:text-sm"
                  popoverContentClassName="w-[320px]"
                  includeReadyToAssign
                  showAvailableForMonth
                  month={transaction.Date ? String(transaction.Date).slice(0, 7) : undefined}
                  defaultOpen
                  onOpenChange={(open) => {
                    if (!open) setEditingCell(null);
                  }}
                />
              </div>
            ) : readOnly ? (
              <span className="block w-full min-w-0 truncate px-2 text-muted-foreground">
                {getSplitCategoryLabel(rawSplit) || '—'}
              </span>
            ) : (
              <SplitCellDisplayButton
                value={getSplitCategoryLabel(rawSplit) || t`Choose category`}
                title={getSplitCategoryLabel(rawSplit) || t`Edit category`}
                onClick={() => setEditingCell({ lineId: line.id, column: 'category' })}
                className="text-muted-foreground"
              />
            )}
          </TableCell>
        );
      case 'payee': {
        const payeeLabel = splitLinePayeeLabel(rawSplit, transaction.Payee) ?? '—';
        return (
          <TableCell className="max-w-0 overflow-hidden text-xs text-muted-foreground xl:text-sm">
            {isEditing('payee') ? (
              <div className="w-full min-w-0 max-w-full overflow-hidden [&>*]:w-full [&>*]:min-w-0">
                <SplitLinePayeeCell
                  budgetId={budgetId}
                  parent={transaction}
                  payee={line.payee ?? ''}
                  transferAccountId={line.transfer_account_id}
                  onChange={(patch) => {
                    handleUpdateSplit(line.id, patch);
                    setEditingCell(null);
                  }}
                  triggerClassName="h-8 min-w-0 w-full max-w-full overflow-hidden px-2 text-xs xl:text-sm"
                  defaultOpen
                  onOpenChange={(open) => {
                    if (!open) setEditingCell(null);
                  }}
                />
              </div>
            ) : readOnly ? (
              <span
                className="block w-full min-w-0 truncate px-2"
                title={payeeLabel === '—' ? undefined : payeeLabel}
              >
                {payeeLabel}
              </span>
            ) : (
              <SplitCellDisplayButton
                value={payeeLabel}
                title={payeeLabel === '—' ? t`Edit payee` : payeeLabel}
                onClick={() => setEditingCell({ lineId: line.id, column: 'payee' })}
              />
            )}
          </TableCell>
        );
      }
      case 'memo': {
        const memoText = line.memo ?? '';
        return (
          <TableCell className="min-w-0 overflow-hidden text-xs text-muted-foreground xl:text-sm">
            {isEditing('memo') ? (
              <EditableCell
                value={memoText}
                onCommit={(nextVal) => {
                  const nextMemo = String(nextVal ?? '');
                  if (nextMemo !== memoText) {
                    handleUpdateSplit(line.id, { memo: nextMemo });
                  }
                  setEditingCell(null);
                }}
                placeholder={t`Memo`}
                autoFocus
                onEditingChange={(editing) => {
                  if (!editing) setEditingCell(null);
                }}
              />
            ) : readOnly ? (
              <div className="px-2">
                <SplitMemoText memo={memoText} />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setEditingCell({ lineId: line.id, column: 'memo' })}
                title={memoText || t`Edit memo`}
                className="min-h-8 w-full min-w-0 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <SplitMemoText memo={memoText} />
              </button>
            )}
          </TableCell>
        );
      }
      case 'inflow':
      case 'outflow': {
        const flow = column;
        const value = line[flow] ?? 0;
        const colorClass = flow === 'inflow' ? 'text-success' : 'text-destructive';
        return (
          <TableCell className={cn('text-right font-mono text-xs', colorClass)}>
            {isEditing(flow) ? (
              <CalculatorCell
                value={asMilli(value)}
                onCommit={(val) => {
                  const nextVal = Math.abs(val);
                  if (nextVal !== value) {
                    handleUpdateSplit(line.id, {
                      [flow]: nextVal,
                      ...(nextVal ? { [flow === 'inflow' ? 'outflow' : 'inflow']: 0 } : {}),
                    });
                  }
                  setEditingCell(null);
                }}
                formatter={(val) => editFormatter.format(val)}
                localizer={currentFormatter}
                inputAlign="right"
                placeholder="0.00"
                className="w-full"
                displayClassName={cn('text-xs font-mono', colorClass)}
                inputClassName="text-right text-xs font-mono h-8"
                zeroAsEmpty
                autoFocus
                onEditingChange={(editing) => {
                  if (!editing) setEditingCell(null);
                }}
              />
            ) : readOnly ? (
              <span className="px-2">
                {value ? formatMilli(currentFormatter, asMilli(value)) : '—'}
              </span>
            ) : (
              <SplitCellDisplayButton
                value={value ? formatMilli(currentFormatter, asMilli(value)) : '—'}
                title={t`Edit ${flow}`}
                onClick={() => setEditingCell({ lineId: line.id, column: flow })}
                className={cn('text-right font-mono', colorClass)}
              />
            )}
          </TableCell>
        );
      }
      default:
        return <TableCell />;
    }
  };

  return (
    <>
      {isLoading ? (
        <TableRow data-row-key={rowKey} className="bg-muted/20 hover:bg-muted/20">
          <TableCell
            colSpan={columnCount}
            className="border-l-2 border-l-primary/40 py-2 pl-10 text-xs text-muted-foreground"
          >
            <Trans>Loading splits...</Trans>
          </TableCell>
        </TableRow>
      ) : lines.length === 0 ? (
        <TableRow data-row-key={rowKey} className="bg-muted/20 hover:bg-muted/20">
          <TableCell
            colSpan={columnCount}
            className="border-l-2 border-l-primary/40 py-2 pl-10 text-xs text-muted-foreground"
          >
            <Trans>No split lines yet. Add a line below.</Trans>
          </TableCell>
        </TableRow>
      ) : (
        lines.map((line, idx) => {
          const rawSplit = (draftLines ? line : (splits[idx] ?? line)) as unknown as SplitLike &
            Record<string, unknown>;
          const target = receivedTarget(line);
          return (
            <React.Fragment key={line.id}>
              <TableRow
                data-row-key={rowKey}
                className={cn(
                  'bg-muted/20 hover:bg-muted/30',
                  compact ? 'h-9 [&>td]:py-0.5' : 'h-12 [&>td]:py-1.5'
                )}
              >
                <TableCell className="sticky left-0 z-10 border-l-2 border-l-primary/40 bg-background p-0 text-center">
                  <div className="absolute inset-0 flex items-center justify-center bg-muted/20 text-muted-foreground/70">
                    <CornerDownRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </div>
                </TableCell>

                {columns.map((column) => (
                  <React.Fragment key={column}>
                    {renderSplitCell(column, line, rawSplit, idx)}
                  </React.Fragment>
                ))}

                <TableCell className="px-1 text-center">
                  {!readOnly && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      aria-label={t`Remove split line`}
                      disabled={saveSplits.isPending || clearSplits.isPending}
                      onClick={() => handleRemoveSplit(line.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </TableCell>
              </TableRow>

              {!readOnly && target && (
                <TableRow
                  data-row-key={rowKey}
                  className="border-t-0 bg-muted/20 hover:bg-muted/20"
                >
                  <TableCell
                    colSpan={columnCount}
                    className="border-l-2 border-l-primary/40 pt-0 pl-10"
                  >
                    <SplitReceivedAmount
                      target={target}
                      lineIsInflow={Number(line.inflow) > 0}
                      value={line.received_amount}
                      onCommit={(value) =>
                        handleUpdateSplit(line.id, {
                          received_amount: value || null,
                          received_auto: false,
                        })
                      }
                    />
                  </TableCell>
                </TableRow>
              )}
            </React.Fragment>
          );
        })
      )}

      {/* Compact footer row: Add split line + status only (omitted in read-only mode) */}
      {!readOnly && (
        <TableRow
          data-row-key={rowKey}
          className="border-b-2 border-b-border bg-muted/30 hover:bg-muted/30"
        >
          <TableCell colSpan={columnCount} className="border-l-2 border-l-primary/40 px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <Button
                variant="outline"
                size="sm"
                onClick={handleAddSplit}
                disabled={saveSplits.isPending || clearSplits.isPending}
                className="h-7 gap-1.5 px-2.5 text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                <Trans>Add split line</Trans>
              </Button>
              {isDirty && remaining !== 0 && (
                <span className="text-primary">
                  <Trans>
                    Net remaining{' '}
                    <strong>{formatMilli(editFormatter, asMilli(Math.abs(remaining)))}</strong>
                  </Trans>
                </span>
              )}
              {missingHint && (
                <span className="text-destructive" data-testid="split-save-hint">
                  {missingHint}
                </span>
              )}
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

export interface ProjectedSplitRowsProps {
  transaction: GetTransactionsByAccountRow;
  columns: readonly TransactionColumnId[];
  editorDirectories: TransactionEditorDirectories;
  accountLocalizer: Intl.NumberFormat;
  budgetId: number;
  compact?: boolean;
}

/** Read-only inline split rows for projected recurring occurrences, read from the template. */
export function ProjectedSplitRows({
  transaction,
  columns,
  editorDirectories,
  accountLocalizer,
  budgetId,
  compact = false,
}: ProjectedSplitRowsProps) {
  const { t } = useLingui();
  const columnCount = columns.length + FIXED_COLUMN_COUNT;
  const rowKey = String(transaction.ID);
  const { data: templates = [], isLoading } = useRecurringTemplates(budgetId, true);

  const template = useMemo(
    () => templates.find((item) => item.id === transaction.RecurringTransactionID),
    [templates, transaction.RecurringTransactionID]
  );

  const categoriesById = useMemo(
    () => new Map(editorDirectories.categories.map((cat) => [cat.ID, cat.Name])),
    [editorDirectories.categories]
  );
  const accountsById = useMemo(
    () => new Map(editorDirectories.accounts.map((acc) => [acc.ID, acc.Name])),
    [editorDirectories.accounts]
  );

  const splits = template?.splits ?? [];

  if (isLoading) {
    return (
      <TableRow data-row-key={rowKey} className="bg-muted/20 hover:bg-muted/20">
        <TableCell
          colSpan={columnCount}
          className="border-l-2 border-l-primary/40 py-2 pl-10 text-xs text-muted-foreground"
        >
          <Trans>Loading splits...</Trans>
        </TableCell>
      </TableRow>
    );
  }

  if (splits.length === 0) {
    return (
      <TableRow data-row-key={rowKey} className="bg-muted/20 hover:bg-muted/20">
        <TableCell
          colSpan={columnCount}
          className="border-l-2 border-l-primary/40 py-2 pl-10 text-xs text-muted-foreground"
        >
          <Trans>No split lines for this transaction.</Trans>
        </TableCell>
      </TableRow>
    );
  }

  return (
    <>
      {splits.map((line, idx) => {
        const transferName =
          line.transferAccountId != null ? accountsById.get(line.transferAccountId) : undefined;
        const categoryLabel =
          line.transferAccountId != null
            ? transferName
              ? t`Transfer: ${transferName}`
              : t`Transfer`
            : line.categoryId != null
              ? (categoriesById.get(line.categoryId) ?? '—')
              : '—';
        const payeeLabel =
          line.payee ||
          (transferName ? t`Transfer: ${transferName}` : null) ||
          transaction.Payee ||
          '—';
        const memoText = line.memo ?? '';

        return (
          <TableRow
            key={`${rowKey}-projected-split-${idx}`}
            data-row-key={rowKey}
            className={cn(
              'bg-primary/[0.03] hover:bg-primary/[0.05]',
              compact ? 'h-9 [&>td]:py-0.5' : 'h-12 [&>td]:py-1.5'
            )}
          >
            <TableCell className="sticky left-0 z-10 border-l-2 border-l-primary/40 bg-background p-0 text-center">
              <div className="absolute inset-0 flex items-center justify-center bg-primary/[0.03] text-muted-foreground/70">
                <CornerDownRight className="h-3.5 w-3.5" aria-hidden="true" />
              </div>
            </TableCell>

            {columns.map((column) => {
              switch (column) {
                case 'category':
                  return (
                    <TableCell
                      key={column}
                      className="max-w-0 overflow-hidden text-xs text-muted-foreground xl:text-sm"
                    >
                      <span className="block w-full min-w-0 truncate px-2" title={categoryLabel}>
                        {categoryLabel}
                      </span>
                    </TableCell>
                  );
                case 'payee':
                  return (
                    <TableCell
                      key={column}
                      className="max-w-0 overflow-hidden text-xs text-muted-foreground xl:text-sm"
                    >
                      <span
                        className="block w-full min-w-0 truncate px-2"
                        title={payeeLabel === '—' ? undefined : payeeLabel}
                      >
                        {payeeLabel}
                      </span>
                    </TableCell>
                  );
                case 'memo':
                  return (
                    <TableCell
                      key={column}
                      className="min-w-0 overflow-hidden text-xs text-muted-foreground xl:text-sm"
                    >
                      <div className="px-2">
                        <SplitMemoText memo={memoText} />
                      </div>
                    </TableCell>
                  );
                case 'inflow':
                case 'outflow': {
                  const value = line[column] ?? 0;
                  const colorClass =
                    column === 'inflow' ? 'text-success/80' : 'text-destructive/80';
                  return (
                    <TableCell
                      key={column}
                      className={cn('text-right font-mono text-xs', colorClass)}
                    >
                      <span className="px-2">
                        {value ? formatMilli(accountLocalizer, asMilli(value)) : '—'}
                      </span>
                    </TableCell>
                  );
                }
                default:
                  return <TableCell key={column} />;
              }
            })}

            <TableCell />
          </TableRow>
        );
      })}
    </>
  );
}
