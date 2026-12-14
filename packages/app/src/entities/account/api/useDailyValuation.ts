import { useMemo } from 'react';
import type { Account } from '@budgero/core/browser';
import { useDailyRates } from '@entities/currency/api/useMonthEndRates';
import { useBudgetRevaluations } from '@entities/currency/api/useRevaluationSummary';
import type { DailyValuation } from '@entities/account/lib/valued-balances';
import { getTodayISO } from '@shared/lib/date-utils';
import { useUiStore } from '@shared/store/useUiStore';

/**
 * What the daily balance charts need to value foreign-currency and crypto
 * accounts: the budget currency, sampled closing rates from `fromDate` on
 * (loaded once per device, in the background) and the dated rate changes.
 */
export function useDailyValuation(
  budgetId: number,
  accounts: readonly Pick<Account, 'Currency'>[] | undefined,
  fromDate: string
) {
  const budgetCurrency = useUiStore((state) => state.selectedBudget?.DisplayCurrency ?? '');
  const today = getTodayISO();
  const currencies = useMemo(
    () => (accounts ?? []).map((account) => account.Currency ?? ''),
    [accounts]
  );
  const { rates } = useDailyRates(budgetCurrency, currencies, fromDate, today);
  const { data: revaluations, isLoading } = useBudgetRevaluations(budgetId);
  const valuation = useMemo<DailyValuation>(
    () => ({ budgetCurrency, rates, today }),
    [budgetCurrency, rates, today]
  );
  return { valuation, revaluations, isLoading };
}
