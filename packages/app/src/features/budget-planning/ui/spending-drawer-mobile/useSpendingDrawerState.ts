import { goalTargetInBudgetCurrency, isGoalPaused } from '@budgero/core/browser';
import { useAccounts } from '@entities/account/api/useAccounts';
import { useCategories } from '@entities/category/api/useCategories';
import { useGoalsByCategories } from '@entities/goal/api/useGoals';
import {
  useProjectedTransactions,
  useRecurringTemplates,
} from '@entities/recurring/api/useRecurringTransactions';
import { type TransactionColumnName as DbTransactionColumn } from '@entities/transaction/api/mutations';
import {
  useDeleteTransaction,
  useTransactionsByCategoryAndMonth,
} from '@entities/transaction/api/useTransactions';
import { useTransactionCellCommit } from '@features/transactions/api/useTransactionCellCommit';
import { confirmReconciledDelete } from '@features/transactions/ui/reconciled-edit';
import { useLingui } from '@lingui/react/macro';
import { calculateDailyAllowance } from '@shared/lib/budget-pacing';
import { asMilli, ZERO_MILLI } from '@shared/lib/currency/milli';
import { getTodayISO } from '@shared/lib/date-utils';
import { useUiStore } from '@shared/store/useUiStore';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { monthBounds, useActivityVisibilityOptions } from '../../lib/useActivityVisibilityOptions';
import { ROWS_PER_PAGE } from './constants';
import {
  calculateCumulativeData,
  calculateGoalStatus,
  resolveAccountIdForTx,
} from './spending-drawer.utils';
import type { SelectedCategory, Transaction } from './types';

export function useSpendingDrawerState(
  selectedCategory: SelectedCategory | null,
  currentMonth: string,
  options?: { deferCalculations?: boolean }
) {
  const { t } = useLingui();

  const deferCalculations = options?.deferCalculations ?? false;
  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const globalLocalizer = useUiStore((state) => state.globalLocalizer);

  const {
    includeScheduledTransactions,
    setIncludeScheduledTransactions,
    includeRecurrentTransactions,
    setIncludeRecurrentTransactions,
  } = useActivityVisibilityOptions();
  const { fromDate, toDate } = useMemo(() => monthBounds(currentMonth), [currentMonth]);
  const today = getTodayISO();

  const { data: accounts } = useAccounts(selectedBudget?.ID || 0);
  const { data: categories } = useCategories(selectedBudget?.ID || 0);
  const { data: goalsData } = useGoalsByCategories(
    selectedCategory ? [selectedCategory.id] : [],
    currentMonth
  );
  const { data: transactions = [], isLoading: loading } = useTransactionsByCategoryAndMonth(
    selectedBudget?.ID || 0,
    selectedCategory?.name || '',
    currentMonth
  );
  const { data: projectedTransactions = [] } = useProjectedTransactions(selectedBudget?.ID || 0, {
    fromDate,
    toDate,
  });
  const { data: recurringTemplates = [] } = useRecurringTemplates(selectedBudget?.ID || 0, true);

  // A goal paused this month sets no pace or allowance.
  const monthlyGoalRow = goalsData?.find(
    (g) =>
      g.CategoryID === selectedCategory?.id &&
      g.Type === 'monthly' &&
      !isGoalPaused(g, currentMonth)
  );
  // In the budget currency (a goal can be set in another one).
  const monthlyGoal = monthlyGoalRow ? goalTargetInBudgetCurrency(monthlyGoalRow) : undefined;
  const selectedCategoryData = categories?.find((c) => c.ID === selectedCategory?.id);

  const [page, setPage] = useState(0);

  const [collapsedDates, setCollapsedDates] = useState<Set<string>>(new Set());

  const [quickViewOpen, setQuickViewOpen] = useState(false);
  const [quickViewTx, setQuickViewTx] = useState<Transaction | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [recatOpen, setRecatOpen] = useState(false);
  const [recatTx, setRecatTx] = useState<Transaction | null>(null);

  const cellCommit = useTransactionCellCommit();
  const deleteTransaction = useDeleteTransaction();

  const normalizedTransactions = useMemo(() => {
    const fallbackCategoryName = selectedCategory?.name || '';
    const fallbackCategoryId = selectedCategory?.id ?? null;

    return (transactions as Transaction[]).map((tx) => ({
      ...tx,
      Category: tx.Category || fallbackCategoryName,
      CategoryID: tx.CategoryID ?? fallbackCategoryId,
    }));
  }, [transactions, selectedCategory]);

  // Whole month filtered by the Activity visibility toggles (future scheduled / recurrent).
  const filteredTransactions = useMemo(() => {
    if (deferCalculations) return [];
    const base = includeScheduledTransactions
      ? normalizedTransactions
      : normalizedTransactions.filter((tx) => String(tx.Date ?? '').slice(0, 10) <= today);

    if (!includeRecurrentTransactions || !selectedCategory) return base;

    const templatesById = new Map(recurringTemplates.map((tpl) => [tpl.id, tpl]));
    const extra: Transaction[] = [];
    for (const tx of projectedTransactions) {
      const day = String(tx.Date ?? '').slice(0, 10);
      if (day < fromDate || day > toDate || day <= today) continue;
      if (tx.Category === 'Split') {
        const tpl = templatesById.get(tx.RecurringTransactionID);
        if (!tpl?.splits) continue;
        tpl.splits.forEach((line, idx) => {
          if (line.categoryId !== selectedCategory.id) return;
          extra.push({
            ID: tx.ID * 1000 - idx,
            Date: tx.Date,
            Memo: line.memo || tx.Memo,
            Account: tx.Account,
            AccountID: tx.AccountID,
            CategoryID: selectedCategory.id,
            Category: selectedCategory.name,
            Payee: line.payee || tx.Payee,
            InflowConverted: asMilli(line.inflow ?? 0),
            OutflowConverted: asMilli(line.outflow ?? 0),
          });
        });
      } else if (tx.CategoryID === selectedCategory.id) {
        extra.push({
          ID: tx.ID,
          Date: tx.Date,
          Memo: tx.Memo,
          Account: tx.Account,
          AccountID: tx.AccountID,
          CategoryID: tx.CategoryID,
          Category: tx.Category ?? selectedCategory.name,
          Payee: tx.Payee,
          InflowConverted: tx.InflowConverted,
          OutflowConverted: tx.OutflowConverted,
        });
      }
    }

    return extra.length > 0 ? [...base, ...extra] : base;
  }, [
    deferCalculations,
    normalizedTransactions,
    includeScheduledTransactions,
    includeRecurrentTransactions,
    selectedCategory,
    projectedTransactions,
    recurringTemplates,
    fromDate,
    toDate,
    today,
  ]);

  const { cumulativeData, totalSpent } = useMemo(() => {
    if (deferCalculations) {
      return { cumulativeData: [], totalSpent: ZERO_MILLI };
    }
    const excludeFromBudgetPace = !!selectedCategoryData?.ExcludeFromBudgetPace;
    return calculateCumulativeData(
      filteredTransactions,
      currentMonth,
      monthlyGoal,
      excludeFromBudgetPace
    );
  }, [filteredTransactions, currentMonth, monthlyGoal, selectedCategoryData, deferCalculations]);

  const goalStatus = useMemo(
    () => calculateGoalStatus(totalSpent, monthlyGoal),
    [totalSpent, monthlyGoal]
  );

  const dailyAllowance = useMemo(
    () => calculateDailyAllowance(monthlyGoal, totalSpent, currentMonth),
    [monthlyGoal, totalSpent, currentMonth]
  );

  const maxValue =
    cumulativeData.length > 0 ? Math.max(...cumulativeData.map((d) => d.cumulative)) : 100;

  const shouldShowBudgetPace =
    !!monthlyGoal && !!selectedCategoryData && !selectedCategoryData.ExcludeFromBudgetPace;

  // Reset transient list state when category or month changes.
  useEffect(() => {
    queueMicrotask(() => {
      setPage(0);
      setCollapsedDates(new Set());
    });
  }, [selectedCategory?.id, currentMonth]);

  const handleTransactionClick = useCallback((transaction: Transaction) => {
    setQuickViewTx(transaction);
    setQuickViewOpen(true);
  }, []);

  const toggleDateCollapse = useCallback((dateKey: string) => {
    setCollapsedDates((prev) => {
      const newCollapsed = new Set(prev);
      if (newCollapsed.has(dateKey)) {
        newCollapsed.delete(dateKey);
      } else {
        newCollapsed.add(dateKey);
      }
      return newCollapsed;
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

  return {
    selectedBudget,
    globalLocalizer,
    filteredTransactions,
    cumulativeData,
    totalSpent,
    goalStatus,
    dailyAllowance,
    maxValue,
    shouldShowBudgetPace,
    includeScheduledTransactions,
    setIncludeScheduledTransactions,
    includeRecurrentTransactions,
    setIncludeRecurrentTransactions,
    loading,

    page,
    setPage,
    rowsPerPage: ROWS_PER_PAGE,

    collapsedDates,
    toggleDateCollapse,

    quickViewOpen,
    setQuickViewOpen,
    quickViewTx,

    confirmDeleteOpen,
    setConfirmDeleteOpen,
    handleDeleteTx,
    isDeleting: deleteTransaction.isPending,

    recatOpen,
    setRecatOpen,
    recatTx,
    handleRecategorize,
    openRecategorize,
    openDeleteConfirm,

    handleTransactionClick,
    handleQuickCommit,

    isPending: cellCommit.isPending,
    pendingId: cellCommit.pendingId,
  };
}
