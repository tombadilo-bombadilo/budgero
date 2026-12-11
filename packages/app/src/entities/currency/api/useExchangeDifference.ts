import { useQuery } from '@tanstack/react-query';
import { getExchangeRate } from '@entities/currency/lib/currency-utils';
import { getTodayISO } from '@shared/lib/date-utils';
import { useUiStore } from '@shared/store/useUiStore';
import { calculateExchangeDifference, type ExchangeDifference } from '../lib/exchange-difference';

export interface ExchangeDifferenceParams {
  sentAmount: number | null | undefined;
  receivedAmount: number | null | undefined;
  sourceCurrency: string | null | undefined;
  destinationCurrency: string | null | undefined;
}

/**
 * The exchange gain or loss of a transfer between two currencies at today's
 * market rates, in the budget currency. Today's rates, not the transfer
 * date's: that is what the account is valued at right after the save, so the
 * number shown is the number the account and Ready to Assign change by.
 */
export function useExchangeDifference(params: ExchangeDifferenceParams): {
  result: ExchangeDifference | null;
  budgetCurrency: string | undefined;
} {
  const budgetId = useUiStore((state) => state.selectedBudget?.ID);
  const budgetCurrency = useUiStore((state) => state.selectedBudget?.DisplayCurrency);
  const { sourceCurrency, destinationCurrency } = params;
  const today = getTodayISO();
  const enabled = Boolean(
    budgetId &&
    budgetCurrency &&
    sourceCurrency &&
    destinationCurrency &&
    sourceCurrency !== destinationCurrency
  );

  const { data: rates } = useQuery({
    queryKey: [
      'exchangeDifferenceRates',
      budgetId,
      budgetCurrency,
      sourceCurrency,
      destinationCurrency,
      today,
    ],
    enabled,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const [source, destination] = await Promise.all([
        getExchangeRate(
          sourceCurrency as string,
          budgetCurrency as string,
          today,
          budgetId as number
        ),
        getExchangeRate(
          destinationCurrency as string,
          budgetCurrency as string,
          today,
          budgetId as number
        ),
      ]);
      return { source, destination };
    },
  });

  if (!enabled || !rates || !budgetCurrency) return { result: null, budgetCurrency };
  return {
    budgetCurrency,
    result: calculateExchangeDifference({
      sentAmount: params.sentAmount ?? 0,
      receivedAmount: params.receivedAmount ?? 0,
      sourceCurrency: sourceCurrency as string,
      destinationCurrency: destinationCurrency as string,
      budgetCurrency,
      sourceToBudgetRate: rates.source,
      destinationToBudgetRate: rates.destination,
    }),
  };
}
