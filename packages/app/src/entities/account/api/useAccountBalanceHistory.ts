import { useMemo } from 'react';
import { startOfDay } from 'date-fns';
import { useAccounts } from '@entities/account/api/useAccounts';
import { useBalanceHistoryRows } from '@entities/account/api/useBalanceHistoryRows';
import { useDailyValuation } from '@entities/account/api/useDailyValuation';
import { netWorthWindowStart } from '@entities/account/lib/net-worth-series';
import { valueDailyBalances } from '@entities/account/lib/valued-balances';
import { useUiStore } from '@shared/store/useUiStore';

export interface AccountBalancePoint {
  date: string;
  balance: number;
}

/**
 * Daily value of one account over the last `periodMonths` months, in the
 * budget currency and valued like every other balance chart (see
 * valueDailyBalances): a BTC or EUR account moves with its rate.
 *
 * Shares the budget-wide per-day aggregates with the net worth chart, so a
 * page of sparklines runs one query.
 */
export function useAccountBalanceHistory(accountId: number, periodMonths = 6) {
  const budgetId = useUiStore((state) => state.selectedBudget?.ID ?? 0);
  const { data: accounts, isLoading: accountsLoading } = useAccounts(budgetId);
  const fromDate = netWorthWindowStart(periodMonths);
  const { data: rows, isLoading: rowsLoading } = useBalanceHistoryRows(budgetId, fromDate, 'day');
  const {
    valuation,
    revaluations,
    isLoading: valuationLoading,
  } = useDailyValuation(budgetId, accounts, fromDate);

  const data = useMemo<AccountBalancePoint[] | undefined>(() => {
    const account = accounts?.find((candidate) => candidate.ID === accountId);
    if (!accountId || !accounts || !rows || !revaluations) return undefined;
    if (!account) return [];
    const end = new Date();
    const start = new Date(end);
    start.setMonth(start.getMonth() - periodMonths);
    const { dates, byAccount, firstDate } = valueDailyBalances(
      [account],
      rows.filter((row) => row.AccountId === accountId),
      revaluations.filter((row) => row.AccountID === accountId),
      startOfDay(start),
      startOfDay(end),
      valuation
    );
    const values = byAccount.get(accountId) ?? [];
    const first = firstDate.get(accountId) ?? '';
    return dates
      .map((date, index) => ({ date, balance: values[index] ?? 0 }))
      .filter((point) => point.date >= first);
  }, [accountId, accounts, rows, revaluations, periodMonths, valuation]);

  return { data, isLoading: accountsLoading || rowsLoading || valuationLoading };
}
