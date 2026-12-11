import { useMemo } from 'react';
import { useAccounts } from '@entities/account/api/useAccounts';
import { useBalanceHistoryRows } from '@entities/account/api/useBalanceHistoryRows';
import { useBudgetRevaluations } from '@entities/currency/api/useRevaluationSummary';
import { useMonthEndRates } from '@entities/currency/api/useMonthEndRates';
import { useUiStore } from '@shared/store/useUiStore';
import { getTodayISO } from '@shared/lib/date-utils';
import {
  balanceRowsToLedger,
  buildMonthlyAssetHistory,
  monthlyAssetMonthKeys,
  monthlyAssetWindowStart,
  type MonthlyAssetPoint,
} from '@entities/account/lib/net-worth-series';

export type { MonthlyAssetPoint } from '@entities/account/lib/net-worth-series';

/**
 * Monthly asset/liability breakdown for the last N months.
 *
 * Computed over `useAccounts` + per-month ledger aggregates +
 * `useBudgetRevaluations` — memoized
 * rather than cached in the query client, so it can never serve stale data
 * across spaces.
 */
export function useMonthlyAssetHistory(budgetId: number, months = 24) {
  const { data: accounts, isLoading: accountsLoading } = useAccounts(budgetId);
  const fromDate = monthlyAssetWindowStart(months);
  const { data: rows, isLoading: rowsLoading } = useBalanceHistoryRows(budgetId, fromDate, 'month');
  const { data: revaluations, isLoading: revaluationsLoading } = useBudgetRevaluations(budgetId);

  // Foreign-currency and crypto accounts: value past months at closing rates.
  const budgetCurrency = useUiStore((state) => state.selectedBudget?.DisplayCurrency ?? '');
  const currentMonth = getTodayISO().slice(0, 7);
  const monthKeys = useMemo(() => monthlyAssetMonthKeys(months), [months]);
  const currencies = useMemo(
    () => (accounts ?? []).filter((a) => !a.Deleted).map((account) => account.Currency),
    [accounts]
  );
  const { rates, isLoading: ratesLoading } = useMonthEndRates(
    budgetCurrency,
    currencies,
    monthKeys,
    currentMonth
  );

  const data = useMemo<MonthlyAssetPoint[] | undefined>(() => {
    if (!budgetId || !accounts || !rows || !revaluations) return undefined;
    if (accounts.length === 0) return [];
    return buildMonthlyAssetHistory(accounts, balanceRowsToLedger(rows), revaluations, months, {
      budgetCurrency,
      rates,
      currentMonth,
    });
  }, [budgetId, accounts, rows, revaluations, months, budgetCurrency, rates, currentMonth]);

  return {
    data,
    isLoading: accountsLoading || rowsLoading || revaluationsLoading || ratesLoading,
  };
}
