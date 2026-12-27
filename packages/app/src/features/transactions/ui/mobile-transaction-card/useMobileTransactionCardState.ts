import { useState, useEffect, useMemo } from 'react';
import type {
  GetTransactionsByAccountRow,
  TransactionSplitWithMirror,
} from '@budgero/core/browser';
import {
  useTransactionSplits,
  useUpsertSplits,
  useClearSplits,
  useUpdateTransactionColumn,
} from '@entities/transaction/api/useTransactions';
import { getRuntime } from '@shared/runtime/global';
import { toastError } from '@shared/lib/errors';
import { t } from '@lingui/core/macro';
import {
  editableSplitReceived,
  extractSplitFlows,
  receivedFromMirror,
} from '../desktop-table/table-utils';
import { confirmClearSplits, confirmSplitSave } from '../reconciled-edit/reconciled-edit-confirm';
import { followEnteredReceived } from '../../lib/split-transfer';
import {
  isOneSidedSplitLine,
  prepareSplitLines,
  splitLinesNet,
  splitLineTransfers,
  splitParentTotalChange,
  type EditedSplitLine,
} from '../../lib/split-edit';
import { loanLineOf, loansPaidByLines } from '../../lib/loan-lines';
import { useSplitParentAccount } from '../split-transfer/useSplitParentAccount';
import { useAutoReceivedSplitAmounts } from '../split-transfer/useAutoReceivedAmounts';

export interface SplitLine extends EditedSplitLine {
  id?: number;
}

interface UseMobileTransactionCardStateProps {
  transaction: GetTransactionsByAccountRow;
  budgetId: number;
  getPrimaryInflow: (transaction: GetTransactionsByAccountRow) => number;
  getPrimaryOutflow: (transaction: GetTransactionsByAccountRow) => number;
  forceExpand?: boolean;
  forceLoadSplits?: boolean;
  amountCurrency: 'converted' | 'native';
}

export function useMobileTransactionCardState({
  transaction,
  budgetId,
  getPrimaryInflow,
  getPrimaryOutflow,
  forceExpand = false,
  forceLoadSplits = false,
  amountCurrency,
}: UseMobileTransactionCardStateProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [editSplits, setEditSplits] = useState<SplitLine[] | null>(null);
  // Edited transaction total while in split edit mode; null = keep current total
  const [editTotal, setEditTotal] = useState<number | null>(null);

  // Projected rows (a split recurring template's) have no stored lines.
  const shouldLoadSplits =
    !transaction.IsProjected &&
    (forceLoadSplits || transaction.Category === 'Split' || editSplits !== null);

  const { data: splits = [], isLoading: splitsLoading } = useTransactionSplits(
    shouldLoadSplits ? transaction.ID : null
  );
  const upsertSplits = useUpsertSplits();
  const clearSplits = useClearSplits();
  const updateTransactionColumn = useUpdateTransactionColumn();
  const { accounts, ownAccount } = useSplitParentAccount(budgetId, transaction);
  const {
    receivedTarget: splitReceivedTarget,
    categoryMode: splitCategoryMode,
    receivedOf,
    missingReceived,
  } = splitLineTransfers(accounts, ownAccount);

  // Transfers move money between your own accounts and cannot be split.
  const isTransfer = !!transaction.TransferID && transaction.TransferID.trim() !== '';
  const canSplitTransaction =
    !isTransfer && (getPrimaryInflow(transaction) !== 0 || getPrimaryOutflow(transaction) !== 0);
  const hasExistingSplits = splits.length > 0;
  const showSplitSection =
    transaction.Category === 'Split' || editSplits !== null || hasExistingSplits;

  // Calculate the true transaction total from splits when available
  // This handles cases where viewing from spending overview only returns a filtered split amount
  const parentSplitNet = useMemo(() => {
    if (splits.length > 0) {
      return splits.reduce((sum, s) => {
        const flows = extractSplitFlows(s, amountCurrency);
        return sum + flows.inflow - flows.outflow;
      }, 0);
    }
    return getPrimaryInflow(transaction) - getPrimaryOutflow(transaction);
  }, [splits, transaction, getPrimaryInflow, getPrimaryOutflow, amountCurrency]);

  const parentIsInflow = parentSplitNet > 0;
  const parentSplitTarget = Math.abs(parentSplitNet);
  const splitTarget = editTotal ?? parentSplitTarget;
  const splitTargetNet = (parentIsInflow ? 1 : -1) * splitTarget;

  const draftSplitNet = editSplits ? splitLinesNet(editSplits) : 0;

  const isClearingSplits = Boolean(editSplits && editSplits.length === 0 && hasExistingSplits);

  // Why Save waits: a cross-currency transfer line has no amount for the other side.
  const splitSaveHint = missingReceived(editSplits);

  const splitSaveDisabled =
    !editSplits ||
    upsertSplits.isPending ||
    clearSplits.isPending ||
    updateTransactionColumn.isPending ||
    (!isClearingSplits &&
      (editSplits.length === 0 ||
        splitTarget <= 0 ||
        !editSplits.every(isOneSidedSplitLine) ||
        // A transfer line to another currency needs what the other account received.
        Boolean(splitSaveHint) ||
        splitTargetNet !== draftSplitNet));

  useAutoReceivedSplitAmounts({
    lines: editSplits,
    setLines: setEditSplits,
    accounts,
    ownAccount,
    amountCurrency,
    date: String(transaction.Date ?? '').slice(0, 10),
    budgetId,
  });

  // Auto-expand when requested (e.g., deep-link navigation) - defer to avoid synchronous cascade
  useEffect(() => {
    if (forceExpand) {
      const id = requestAnimationFrame(() => setIsExpanded(true));
      return () => cancelAnimationFrame(id);
    }
  }, [forceExpand]);

  const toggleExpanded = () => setIsExpanded((prev) => !prev);

  const startEditSplits = () => {
    setEditTotal(null);
    setEditSplits([]);
  };

  const cancelEditSplits = () => {
    setEditTotal(null);
    setEditSplits(null);
  };

  const savedSplitLines = () =>
    splits.map((s: TransactionSplitWithMirror): SplitLine => {
      const flows = extractSplitFlows(s, amountCurrency);
      return {
        id: s.ID,
        category_id: s.CategoryID ?? null,
        transfer_account_id: s.TransferAccountID ?? null,
        memo: s.Memo ?? '',
        payee: s.Payee ?? '',
        ...flows,
        ...receivedFromMirror(s, flows.inflow + flows.outflow),
      };
    });
  const splitLoans = editSplits
    ? loansPaidByLines(
        editSplits.map(loanLineOf),
        ownAccount,
        accounts,
        savedSplitLines().map(loanLineOf)
      )
    : [];

  const initEditSplitsFromExisting = () => {
    setEditTotal(null);
    setEditSplits(savedSplitLines());
  };

  const addSplitLine = () => {
    setEditSplits((prev) => [
      ...(prev || []),
      { id: undefined, category_id: null, memo: '', payee: '', inflow: 0, outflow: 0 },
    ]);
  };

  const removeSplitLine = (idx: number) => {
    setEditSplits((prev) => (prev ?? []).filter((_, i) => i !== idx));
  };

  // An entered received amount scales with its line's amount.
  const updateSplitLine = (idx: number, updates: Partial<SplitLine>) => {
    setEditSplits((prev) =>
      (prev ?? []).map((line, i) =>
        i === idx
          ? followEnteredReceived(line, { ...line, ...updates }, editableSplitReceived())
          : line
      )
    );
  };

  const saveSplits = async () => {
    if (!editSplits) return;

    if (editSplits.length === 0) {
      if (hasExistingSplits) {
        // Removing the lines deletes their transfer mirrors: a reconciled one asks first.
        if (!(await confirmClearSplits(getRuntime()?.services(), transaction.ID))) return;
        await clearSplits.mutateAsync({ transactionId: transaction.ID });
      }
      setEditTotal(null);
      setEditSplits(null);
      return;
    }

    const prepared = prepareSplitLines(editSplits, {
      categoryMode: splitCategoryMode,
      receivedOf,
    });

    // Check if parent transaction amount needs updating (e.g., when viewing from filtered spending overview)
    // The parent transaction's inflow/outflow must match the split total for backend validation.
    const total = splitParentTotalChange(transaction, amountCurrency, splitTargetNet);
    // A reconciled parent or transfer mirror asks first; cancelling keeps the
    // editor open. A missing rate for an entered amount stops here, before
    // anything is written.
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
      return;
    }
    if (!confirmed) return;

    if (total) {
      const accountId =
        (transaction as GetTransactionsByAccountRow & { AccountID?: number }).AccountID ?? 0;
      const inflowColumn = amountCurrency === 'native' ? 'InflowNative' : 'InflowConverted';
      const outflowColumn = amountCurrency === 'native' ? 'OutflowNative' : 'OutflowConverted';
      await updateTransactionColumn.mutateAsync({
        transactionId: transaction.ID,
        column: splitTargetNet >= 0 ? outflowColumn : inflowColumn,
        value: 0,
        accountId,
      });
      await updateTransactionColumn.mutateAsync({
        transactionId: transaction.ID,
        column: splitTargetNet >= 0 ? inflowColumn : outflowColumn,
        value: Math.abs(splitTargetNet),
        accountId,
      });
    }

    try {
      await upsertSplits.mutateAsync({
        transactionId: transaction.ID,
        splits: prepared,
        amountCurrency,
      });
    } catch (error) {
      // E.g. no exchange rate for an entered received amount: keep the editor open.
      toastError(t`Failed to save split transaction`, error);
      return;
    }
    setEditTotal(null);
    setEditSplits(null);
  };

  const remainingAmount = useMemo(() => {
    if (editSplits) {
      return splitTargetNet - splitLinesNet(editSplits);
    }
    const total = splits.reduce((s, l) => {
      const flows = extractSplitFlows(l, amountCurrency);
      return s + flows.inflow - flows.outflow;
    }, 0);
    return parentSplitNet - total;
  }, [editSplits, splits, parentSplitNet, splitTargetNet, amountCurrency]);

  return {
    // Expansion state
    isExpanded,
    toggleExpanded,

    // Split data
    splits,
    splitsLoading,
    editSplits,

    // Split computed values
    canSplitTransaction,
    showSplitSection,
    parentSplitTarget,
    splitTarget,
    setSplitTarget: setEditTotal,
    isClearingSplits,
    splitSaveDisabled,
    remainingAmount,

    // Split actions
    startEditSplits,
    cancelEditSplits,
    initEditSplitsFromExisting,
    addSplitLine,
    removeSplitLine,
    updateSplitLine,
    saveSplits,

    // Transfer lines
    splitReceivedTarget,
    splitSaveHint,
    splitCategoryMode,
    splitLoans,
  };
}
