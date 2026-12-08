import { useMemo } from 'react';
import type { DateRange } from 'react-day-picker';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { extractDateKey, formatDateISO } from '@shared/lib/date-utils';

export interface AccountMetricsInput {
  selectedAccount: {
    BalanceNative?: number | null;
    BalanceConverted?: number | null;
    FutureImpactNative?: number | null;
    FutureImpactConverted?: number | null;
    UnclearedNative?: number | null;
    UnclearedConverted?: number | null;
  } | null;
  allTransactionsData: GetTransactionsByAccountRow[];
  dateRange: DateRange | undefined;
  transactionCurrencyDisplay: 'budget' | 'account';
}

export interface AccountMetricsResult {
  /** Balance in account currency as of today (excluding future transactions) */
  balanceAccountToday: number;
  /** Balance in budget currency as of today (excluding future transactions) */
  balanceConvertedToday: number;
  /** Balance to display based on currency preference */
  displayBalanceToday: number;
  /** Balance of cleared (and reconciled) transactions, in the displayed currency */
  displayClearedBalance: number;
  /** Cleared balance in account currency (what the bank shows) */
  clearedBalanceAccount: number;
  /** Transactions filtered by the date range */
  transactionsData: GetTransactionsByAccountRow[];
}

/**
 * Custom hook for computing account metrics including:
 * - Future transaction impact
 * - Today's balance (excluding future transactions)
 * - Normalized date range
 * - Filtered transactions by date range
 */
export function useAccountMetrics({
  selectedAccount,
  allTransactionsData,
  dateRange,
  transactionCurrencyDisplay,
}: AccountMetricsInput): AccountMetricsResult {
  // Account rows already carry these database aggregates. Reading them here
  // avoids reducing the complete register merely to derive today's balance.
  const futureTransactionImpact = useMemo(
    () => ({
      original: selectedAccount?.FutureImpactNative ?? 0,
      converted: selectedAccount?.FutureImpactConverted ?? 0,
    }),
    [selectedAccount?.FutureImpactNative, selectedAccount?.FutureImpactConverted]
  );

  const balanceAccountToday = useMemo(() => {
    if (!selectedAccount) {
      return 0;
    }
    const base = selectedAccount.BalanceNative ?? 0;
    return base - futureTransactionImpact.original;
  }, [selectedAccount, futureTransactionImpact.original]);

  const balanceConvertedToday = useMemo(() => {
    if (!selectedAccount) {
      return 0;
    }
    if (
      selectedAccount.BalanceConverted !== undefined &&
      selectedAccount.BalanceConverted !== null
    ) {
      const baseConverted = selectedAccount.BalanceConverted ?? 0;
      return baseConverted - futureTransactionImpact.converted;
    }
    return balanceAccountToday;
  }, [selectedAccount, balanceAccountToday, futureTransactionImpact.converted]);

  const displayBalanceToday =
    transactionCurrencyDisplay === 'budget' ? balanceConvertedToday : balanceAccountToday;

  // Cleared balance = full balance minus every uncleared transaction (any date).
  const clearedBalanceAccount =
    (selectedAccount?.BalanceNative ?? 0) - (selectedAccount?.UnclearedNative ?? 0);
  const clearedBalanceConverted =
    selectedAccount?.BalanceConverted !== undefined && selectedAccount?.BalanceConverted !== null
      ? selectedAccount.BalanceConverted - (selectedAccount.UnclearedConverted ?? 0)
      : clearedBalanceAccount;
  const displayClearedBalance =
    transactionCurrencyDisplay === 'budget' ? clearedBalanceConverted : clearedBalanceAccount;

  const normalizedDateRange = useMemo(() => {
    if (!dateRange?.from && !dateRange?.to) {
      return undefined;
    }

    // YYYY-MM-DD keys; string comparison avoids UTC-anchored Date parsing,
    // which excludes range-edge days for users west of UTC.
    const from = dateRange?.from ? formatDateISO(dateRange.from) : undefined;
    const toSource = dateRange?.to ?? dateRange?.from ?? undefined;
    const to = toSource ? formatDateISO(toSource) : undefined;

    return from ? { from, to } : undefined;
  }, [dateRange]);

  // Filter transactions by date range (inclusive, handles single-day selections)
  const transactionsData = useMemo(() => {
    if (!normalizedDateRange?.from) return allTransactionsData;

    return allTransactionsData.filter((tx) => {
      const dayKey = extractDateKey(tx.Date);
      if (dayKey === 'unknown') {
        return false;
      }
      if (dayKey < normalizedDateRange.from) {
        return false;
      }
      if (normalizedDateRange.to && dayKey > normalizedDateRange.to) {
        return false;
      }
      return true;
    });
  }, [allTransactionsData, normalizedDateRange]);

  return {
    balanceAccountToday,
    balanceConvertedToday,
    displayBalanceToday,
    displayClearedBalance,
    clearedBalanceAccount,
    transactionsData,
  };
}
