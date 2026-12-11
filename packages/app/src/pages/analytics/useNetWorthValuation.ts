import { useMemo } from 'react';
import { useMonthEndRates } from '@entities/currency/api/useMonthEndRates';
import { getTodayISO } from '@shared/lib/date-utils';
import type { NetWorthValuation } from './analytics-model';
import type { AnalyticsData } from './useAnalyticsData';

/**
 * How the wealth charts value foreign-currency and crypto accounts in past
 * months: closing rates for the months shown (loaded once per device), plus
 * the dated revaluations for months the rate source does not cover.
 */
export function useNetWorthValuation(
  data: Pick<AnalyticsData, 'accounts' | 'revaluations' | 'budgetCurrency'>,
  months: readonly string[]
): { valuation: NetWorthValuation; isLoading: boolean } {
  const currentMonth = getTodayISO().slice(0, 7);
  const currencies = useMemo(
    () =>
      data.accounts
        .map((account) => account.foreignCurrency)
        .filter((currency): currency is string => Boolean(currency)),
    [data.accounts]
  );
  const { rates, isLoading } = useMonthEndRates(
    data.budgetCurrency,
    currencies,
    months,
    currentMonth
  );
  const valuation = useMemo<NetWorthValuation>(
    () => ({
      revaluations: data.revaluations,
      rates,
      currentMonth,
      budgetCurrency: data.budgetCurrency,
    }),
    [data.revaluations, rates, currentMonth, data.budgetCurrency]
  );
  return { valuation, isLoading };
}
