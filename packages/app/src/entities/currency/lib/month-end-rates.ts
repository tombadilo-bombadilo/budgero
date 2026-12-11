/**
 * Month-end market rates for valuing foreign-currency and crypto accounts in
 * history charts (net worth, assets by type).
 *
 * A transaction keeps the budget value it was saved with, and the revaluation
 * journal ("Currency rate changes") trues an account up to the market on the
 * day a rate update ran. Neither says what a BTC or EUR balance was worth at
 * the end of an earlier month. For that, history charts value the account's
 * own-currency balance at that month's closing rate, where the rate source
 * has one (daily data from RATE_HISTORY_START on).
 */

/** First day the public rate dataset serves; the server clamps earlier dates. */
export const RATE_HISTORY_START = '2024-03-06';

/** currency → month (yyyy-MM) → budget-currency units per 1 unit of currency. */
export type MonthEndRates = ReadonlyMap<string, ReadonlyMap<string, number>>;

export const NO_MONTH_END_RATES: MonthEndRates = new Map();

/** Last day (yyyy-MM-dd) of a yyyy-MM month. */
export function monthEndDate(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number);
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${monthKey}-${String(day).padStart(2, '0')}`;
}

/**
 * The months that get a closing rate: ended before `currentMonth` (the
 * running month uses today's balance) and closed on or after the first day
 * the rate source covers.
 */
export function monthsWithClosingRates(
  monthKeys: readonly string[],
  currentMonth: string
): string[] {
  return [...new Set(monthKeys)]
    .filter((month) => month < currentMonth && monthEndDate(month) >= RATE_HISTORY_START)
    .sort();
}

/**
 * A rate from the server's quotes: `quote` is how many units of `currency`
 * one unit of the budget currency buys, so one unit of `currency` is worth
 * 1 / quote in the budget currency.
 */
export function rateFromQuote(quote: unknown): number | null {
  return typeof quote === 'number' && Number.isFinite(quote) && quote > 0 ? 1 / quote : null;
}

/** Native milliunits × rate, as whole budget-currency milliunits. */
export function marketValue(nativeMilli: number, rate: number): number {
  return Math.round(nativeMilli * rate);
}

/** Read-only lookup helper. */
export function closingRate(
  rates: MonthEndRates,
  currency: string | undefined,
  monthKey: string
): number | null {
  if (!currency) return null;
  return rates.get(currency)?.get(monthKey) ?? null;
}

/**
 * An account's value at the end of `monthKey` in the budget currency: its
 * own-currency balance at that month's closing rate when it is a foreign or
 * crypto account and the month has one, else its booked value (transactions
 * at their stored rates plus the dated revaluations). The running month always
 * uses the booked value, which is today's market value after the daily update.
 */
export function valueAtMonthEnd(input: {
  book: number;
  native: number;
  /** Set only for accounts whose currency is not the budget currency. */
  foreignCurrency?: string;
  monthKey: string;
  currentMonth: string;
  rates: MonthEndRates;
}): number {
  if (!input.foreignCurrency || input.monthKey >= input.currentMonth) return input.book;
  const rate = closingRate(input.rates, input.foreignCurrency, input.monthKey);
  return rate === null ? input.book : marketValue(input.native, rate);
}
