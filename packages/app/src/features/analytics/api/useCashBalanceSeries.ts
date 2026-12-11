import { useMemo } from 'react';
import { parseISO } from 'date-fns';
import type { MonthlyBalanceRow } from '@budgero/core/browser';
import { useAccounts } from '@entities/account/api/useAccounts';
import { useBalanceHistoryRows } from '@entities/account/api/useBalanceHistoryRows';
import { useDailyValuation } from '@entities/account/api/useDailyValuation';
import { valueDailyBalances } from '@entities/account/lib/valued-balances';
import { asMilli } from '@shared/lib/currency/milli';

/** The dashboard's "cash": on-budget checking, savings, cash and crypto. */
const CASH_TYPES = new Set(['checking', 'savings', 'cash', 'crypto']);

/**
 * Daily on-budget cash balance over [startDate, endDate] (yyyy-MM-dd),
 * valued like every other balance chart (see valueDailyBalances), so a BTC
 * or EUR account moves with its rate instead of jumping on the last day.
 * Starts at the first cash transaction, like the query it replaces.
 */
export function useCashBalanceSeries(startDate: string, endDate: string, budgetId: number) {
  const { data: allAccounts } = useAccounts(budgetId);
  const accounts = useMemo(
    () =>
      allAccounts?.filter(
        (account) => account.OnBudget && CASH_TYPES.has((account.Type || '').toLowerCase())
      ),
    [allAccounts]
  );
  const enabled = Boolean(startDate) && Boolean(endDate) && Boolean(budgetId);
  const { data: rows } = useBalanceHistoryRows(enabled ? budgetId : 0, startDate, 'day');
  const { valuation, revaluations } = useDailyValuation(budgetId, accounts, startDate);

  const data = useMemo<MonthlyBalanceRow[] | undefined>(() => {
    if (!enabled || !accounts || !rows || !revaluations) return undefined;
    const ids = new Set(accounts.map((account) => account.ID));
    const { dates, byAccount, firstDate } = valueDailyBalances(
      accounts,
      rows.filter((row) => ids.has(row.AccountId)),
      revaluations.filter((row) => ids.has(row.AccountID)),
      parseISO(startDate),
      parseISO(endDate),
      valuation
    );
    const first = [...firstDate.values()].sort()[0];
    if (!first) return [];
    return dates
      .map((date, index) => {
        let balance = 0;
        for (const values of byAccount.values()) balance += values[index] ?? 0;
        return { Date: date, Balance: asMilli(balance) };
      })
      .filter((row) => row.Date >= first.slice(0, 10));
  }, [enabled, accounts, rows, revaluations, startDate, endDate, valuation]);

  return { data };
}
