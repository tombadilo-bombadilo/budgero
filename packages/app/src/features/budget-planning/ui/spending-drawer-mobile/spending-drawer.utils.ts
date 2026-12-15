import {
  eachDayOfInterval,
  differenceInDays,
  startOfMonth,
  endOfMonth,
  endOfDay,
  endOfToday,
  isSameMonth,
  parseISO,
} from 'date-fns';
import { formatDate as format } from '@shared/lib/date-format';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { extractDateKey, getTodayISO } from '@shared/lib/date-utils';
import { asMilli, toDecimal, ZERO_MILLI, type MilliUnits } from '@shared/lib/currency/milli';
import { roundMilli } from '@shared/lib/currency/round-amount';
import { today } from '@shared/lib/date-preferences';
import type { Transaction, CumulativeDataPoint, GoalStatus } from './types';

/**
 * Maps local Transaction type to GetTransactionsByAccountRow for MobileTransactionCard.
 */
export function mapToTransactionRow(
  tx: Transaction
): GetTransactionsByAccountRow & { AccountID?: number } {
  return {
    ID: tx.ID,
    Date: tx.Date,
    Memo: tx.Memo || '',
    InflowConverted: tx.InflowConverted,
    OutflowConverted: tx.OutflowConverted,
    InflowNative: tx.Inflow_original,
    OutflowNative: tx.Outflow_original,
    CategoryID: tx.CategoryID ?? 0,
    Category: tx.Category || '',
    LabelID: tx.LabelID ?? null,
    Label: tx.Label ?? null,
    LabelColor: tx.LabelColor ?? null,
    Reconciled: false,
    RunningBalanceConverted: null,
    Account: tx.Account || tx.account_name || '',
    AccountID: tx.AccountID ?? tx.account_id, // Include AccountID for split operations
    Payee: tx.Payee || '',
    ExchangeRate: tx.ExchangeRate,
    ExchangeRateOverride: tx.ExchangeRateOverride,
  };
}

export function getTransactionSignedAmount(
  tx: Pick<Transaction, 'InflowConverted' | 'OutflowConverted'>
): MilliUnits {
  if ((tx.InflowConverted || 0) > 0) return tx.InflowConverted || ZERO_MILLI;
  if ((tx.OutflowConverted || 0) > 0) return asMilli(0 - (tx.OutflowConverted || 0));
  return ZERO_MILLI;
}

/**
 * Calculates cumulative spending data with budget pace.
 *
 * `monthlyGoal` and the returned `totalSpent` are milliunits; the chart data
 * points are converted to decimal currency units so axes and tooltips format
 * directly.
 */
export function calculateCumulativeData(
  filteredTransactions: Transaction[],
  currentMonth: string,
  monthlyGoal: MilliUnits | undefined,
  excludeFromBudgetPace: boolean
): { cumulativeData: CumulativeDataPoint[]; totalSpent: MilliUnits } {
  if (!filteredTransactions || filteredTransactions.length === 0) {
    return { cumulativeData: [], totalSpent: ZERO_MILLI };
  }

  const [year, month] = currentMonth.split('-');
  const startDate = startOfMonth(new Date(Number(year), Number(month) - 1, 1));
  const monthEnd = endOfMonth(startDate);

  // Current month runs to today, or further when future-dated rows already count toward Activity.
  const latestKey = filteredTransactions.reduce(
    (latest, tx) => (extractDateKey(tx.Date) > latest ? extractDateKey(tx.Date) : latest),
    ''
  );
  const actualEndDate = isSameMonth(today(), startDate)
    ? latestKey > getTodayISO()
      ? endOfDay(parseISO(latestKey))
      : endOfToday()
    : monthEnd;

  const shouldShowBudgetPace = monthlyGoal && !excludeFromBudgetPace;

  const totalDaysInMonth = differenceInDays(monthEnd, startDate) + 1;
  // Float milliunits — only ever compared or converted to decimal for the chart.
  const dailyBudgetPace = shouldShowBudgetPace ? monthlyGoal / totalDaysInMonth : 0;

  // Map of spending by date key (YYYY-MM-DD), read straight off the stored
  // string so no timezone shift is possible. Values are exact integer
  // milliunit sums.
  const dailySpendMap: Record<string, number> = {};
  filteredTransactions.forEach((tx) => {
    const dayKey = extractDateKey(tx.Date);
    // Net of refunds, matching the category's Activity in the planning table.
    dailySpendMap[dayKey] = (dailySpendMap[dayKey] || 0) + tx.OutflowConverted - tx.InflowConverted;
  });

  const allDates = eachDayOfInterval({
    start: startDate,
    end: actualEndDate,
  });

  let runningTotal = 0;
  const cumulative = allDates.map((date, index) => {
    const dateStr = format(date, 'yyyy-MM-dd');
    const dailySpending = dailySpendMap[dateStr] || 0;
    runningTotal += dailySpending;

    // Calculate budget pace amount (cumulative), in milliunits
    const budgetPaceAmount = shouldShowBudgetPace ? dailyBudgetPace * (index + 1) : 0;

    return {
      date: dateStr,
      value: toDecimal(asMilli(dailySpending)),
      cumulative: toDecimal(asMilli(runningTotal)),
      budgetPace: toDecimal(roundMilli(budgetPaceAmount)),
      isOverPace: shouldShowBudgetPace ? runningTotal > budgetPaceAmount : false,
    };
  });

  return {
    cumulativeData: cumulative,
    totalSpent: asMilli(runningTotal),
  };
}

/**
 * Calculates the goal status based on total spent and monthly goal (both milliunits).
 */
export function calculateGoalStatus(
  totalSpent: MilliUnits,
  monthlyGoal: MilliUnits | undefined
): GoalStatus | null {
  if (!monthlyGoal) return null;

  return {
    percentage: Math.round((totalSpent / monthlyGoal) * 100),
    isOver: totalSpent > monthlyGoal,
    remaining: asMilli(monthlyGoal - totalSpent),
  };
}

/**
 * Resolves account ID from a transaction.
 */
export function resolveAccountIdForTx(
  tx: Transaction,
  accounts: { ID: number; Name: string }[] | undefined
): number {
  const byField = tx.AccountID ?? tx.account_id;
  if (byField) return Number(byField);
  const name = tx.Account || tx.account_name;
  const acc = accounts?.find((a) => a.Name === name);
  return acc?.ID || 0;
}
