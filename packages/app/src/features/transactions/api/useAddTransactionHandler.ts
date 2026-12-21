/**
 * Shared hook for handling add transaction logic.
 * Extracted from useTransactionTable to be used by both desktop and mobile layouts.
 */

import { useCallback } from 'react';
import { useUiStore } from '@shared/store/useUiStore';
import {
  useAddTransaction,
  useAddTransfer,
  type AddTransactionSplitLine,
  type AddTransferResult,
} from '@entities/transaction/api/useTransactions';
import { useCategories } from '@entities/category/api/useCategories';
import type { TransactionEntry } from '@shared/lib/analytics/events';
import { getTodayISO } from '@shared/lib/date-utils';

interface UseAddTransactionHandlerOptions {
  onDialogClose: () => void;
  /** Where the add happens (analytics only). */
  entry?: TransactionEntry;
}

export interface AddTransferRequest {
  date: Date | null;
  /** Optional time of day ('HH:MM'), shared by both legs. */
  time?: string;
  transferId: string;
  memo: string;
  labelId: number | null;
  /** Save both legs as cleared (a leg in a Cash account always is). */
  cleared?: boolean;
  source: {
    categoryId: number;
    payee: string;
    amount: number;
    accountId: number;
    exchangeRateOverride?: number | null;
  };
  destination: {
    categoryId: number;
    payee: string;
    amount: number;
    accountId: number;
    exchangeRateOverride?: number | null;
  };
  keepDialogOpen?: boolean;
}

export function useAddTransactionHandler({
  onDialogClose,
  entry = 'dialog',
}: UseAddTransactionHandlerOptions) {
  const selectedAccount = useUiStore((state) => state.selectedAccount);
  const selectedBudget = useUiStore((state) => state.selectedBudget);

  const { data: categories = [] } = useCategories(
    selectedBudget?.ID || selectedAccount?.BudgetID || 0
  );

  const addTransactionMutation = useAddTransaction(entry);
  const addTransferMutation = useAddTransfer(entry);

  const handleAddTransaction = useCallback(
    async (
      date: Date | null,
      /** 0 = uncategorized. */
      categoryId: number,
      memo: string,
      payee: string,
      outflow: number,
      inflow: number,
      accountId: number,
      labelId: number | null,
      transferId: string | null,
      keepDialogOpen?: boolean,
      exchangeRateOverride?: number | null,
      splits?: AddTransactionSplitLine[],
      /** Optional time of day ('HH:MM'); '' or omitted for none. */
      time?: string,
      cleared?: boolean
    ): Promise<number> => {
      // Don't perform optimistic update - let React Query handle the data flow
      // This prevents the data from getting out of sync

      if (!transferId) {
        transferId = '';
      }
      const transactionDate = date
        ? date.toLocaleDateString('en-CA') // -> "2025-09-26"
        : getTodayISO();
      const id = await addTransactionMutation.mutateAsync({
        inflow,
        outflow,
        accountId,
        categoryId,
        labelId,
        budgetId: selectedBudget?.ID || selectedAccount?.BudgetID || 0,
        date: transactionDate,
        ...(time ? { time } : {}),
        memo,
        payee,
        transferId,
        exchangeRateOverride,
        ...(cleared === undefined ? {} : { cleared }),
        ...(splits ? { splits } : {}),
      });

      // Only close dialog if not keeping it open for "Add Another"
      if (!keepDialogOpen) {
        onDialogClose();
      }
      return id;
    },
    [selectedAccount, selectedBudget, addTransactionMutation, onDialogClose]
  );

  const handleAddTransfer = useCallback(
    async (request: AddTransferRequest): Promise<AddTransferResult> => {
      const transactionDate = request.date
        ? request.date.toLocaleDateString('en-CA')
        : getTodayISO();
      const budgetId = selectedBudget?.ID || selectedAccount?.BudgetID || 0;

      const result = await addTransferMutation.mutateAsync({
        budgetId,
        transferId: request.transferId,
        source: {
          inflow: 0,
          outflow: request.source.amount,
          accountId: request.source.accountId,
          categoryId: request.source.categoryId,
          labelId: request.labelId,
          date: transactionDate,
          ...(request.time ? { time: request.time } : {}),
          ...(request.cleared ? { cleared: true } : {}),
          memo: request.memo,
          payee: request.source.payee,
          exchangeRateOverride: request.source.exchangeRateOverride,
        },
        destination: {
          inflow: request.destination.amount,
          outflow: 0,
          accountId: request.destination.accountId,
          categoryId: request.destination.categoryId,
          labelId: request.labelId,
          date: transactionDate,
          ...(request.time ? { time: request.time } : {}),
          ...(request.cleared ? { cleared: true } : {}),
          memo: request.memo,
          payee: request.destination.payee,
          exchangeRateOverride: request.destination.exchangeRateOverride,
        },
      });

      if (!request.keepDialogOpen) onDialogClose();
      return result;
    },
    [selectedAccount, selectedBudget, addTransferMutation, onDialogClose]
  );

  return {
    handleAddTransaction,
    handleAddTransfer,
    addTransactionMutation,
    addTransferMutation,
    categories,
  };
}
