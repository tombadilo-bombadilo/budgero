import { convertScaled, roundToMinorUnit } from '@budgero/core/browser';

/** Below one cent the two sides count as equal (rounding of the two amounts). */
export const EXCHANGE_DIFFERENCE_MIN = 10;

export interface ExchangeDifferenceInput {
  /** Amount that left the sending account, in its own currency (stored units). */
  sentAmount: number;
  /** Amount that arrived in the receiving account, in its own currency (stored units). */
  receivedAmount: number;
  sourceCurrency: string;
  destinationCurrency: string;
  budgetCurrency: string;
  /** Market rate source currency → budget currency (1 when they are the same). */
  sourceToBudgetRate: number | null;
  /** Market rate destination currency → budget currency (1 when they are the same). */
  destinationToBudgetRate: number | null;
}

export interface ExchangeDifference {
  /** What was sent, at the market rate, in the budget currency (milliunits). */
  sentValue: number;
  /** What was received, at the market rate, in the budget currency (milliunits). */
  receivedValue: number;
  /** receivedValue - sentValue: negative is an exchange loss, positive a gain. */
  difference: number;
}

/**
 * What an exchange between two currencies cost (or gave) at market rates, in
 * the budget currency. Null when there is nothing to compare: one currency,
 * an amount missing, or a rate missing.
 */
export function calculateExchangeDifference(
  input: ExchangeDifferenceInput
): ExchangeDifference | null {
  const { sentAmount, receivedAmount, sourceCurrency, destinationCurrency, budgetCurrency } = input;
  if (!sourceCurrency || !destinationCurrency || sourceCurrency === destinationCurrency)
    return null;
  if (!(sentAmount > 0) || !(receivedAmount > 0)) return null;

  const rateOf = (currency: string, rate: number | null) =>
    currency === budgetCurrency ? 1 : rate && rate > 0 && Number.isFinite(rate) ? rate : null;
  const sourceRate = rateOf(sourceCurrency, input.sourceToBudgetRate);
  const destinationRate = rateOf(destinationCurrency, input.destinationToBudgetRate);
  if (sourceRate === null || destinationRate === null) return null;

  // Whole cents, like the market valuation of the account (roundToMinorUnit).
  const sentValue = roundToMinorUnit(
    convertScaled(sentAmount, sourceRate, sourceCurrency, budgetCurrency),
    budgetCurrency
  );
  const receivedValue = roundToMinorUnit(
    convertScaled(receivedAmount, destinationRate, destinationCurrency, budgetCurrency),
    budgetCurrency
  );
  return { sentValue, receivedValue, difference: receivedValue - sentValue };
}

/** Worth telling the user about: at least one cent either way. */
export const isNotableExchangeDifference = (
  result: ExchangeDifference | null
): result is ExchangeDifference =>
  result !== null && Math.abs(result.difference) >= EXCHANGE_DIFFERENCE_MIN;
