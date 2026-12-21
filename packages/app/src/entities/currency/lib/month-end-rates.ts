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

import { getCurrencyScale } from '@budgero/core/browser';
import { addDays, differenceInCalendarDays, parseISO } from 'date-fns';
import type { CustomCurrencyRate } from '@entities/currency/lib/currency-utils';
import { formatDateISO } from '@shared/lib/date-utils';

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

/**
 * A stored own-currency amount × rate, as a stored budget-currency amount.
 * Storage scales differ by currency (fiat milliunits 1e3, crypto sats 1e8),
 * so the amount is taken to whole units first.
 */
export function marketValue(
  nativeStored: number,
  rate: number,
  nativeCurrency: string,
  budgetCurrency: string
): number {
  const units = nativeStored / getCurrencyScale(nativeCurrency);
  return Math.round(units * rate * getCurrencyScale(budgetCurrency));
}

// ---------------------------------------------------------------------------
// The user's own rates (Settings → Currency)

/** A user-set rate (budget-currency units per unit) and the days it covers. */
export interface CustomRateRange {
  start: string;
  /** Null: no end date. */
  end: string | null;
  rate: number;
}

export type CustomRates = ReadonlyMap<string, readonly CustomRateRange[]>;

export const NO_CUSTOM_RATES: CustomRates = new Map();

/**
 * A budget's own rates per currency, in lookup order. An own rate replaces the
 * market rate on the days it covers, as for account balances (core
 * `CurrencyService.getCustomRate`): the direct pair first, then the inverted
 * one, the latest start date winning. Charts that skip it jump on the last day,
 * when they reach today's balance.
 */
export function toCustomRates(
  rows: readonly Pick<
    CustomCurrencyRate,
    'FromCurrency' | 'ToCurrency' | 'Rate' | 'StartDate' | 'EndDate'
  >[],
  budgetCurrency: string
): CustomRates {
  const usable = rows
    .filter((row) => Number.isFinite(row.Rate) && row.Rate > 0)
    .sort((a, b) => (a.StartDate < b.StartDate ? 1 : a.StartDate > b.StartDate ? -1 : 0));
  const result = new Map<string, CustomRateRange[]>();
  const push = (currency: string, row: (typeof usable)[number], rate: number) => {
    const list = result.get(currency) ?? [];
    list.push({ start: row.StartDate, end: row.EndDate, rate });
    result.set(currency, list);
  };
  for (const row of usable) {
    if (row.ToCurrency === budgetCurrency) push(row.FromCurrency, row, row.Rate);
  }
  for (const row of usable) {
    if (row.FromCurrency === budgetCurrency) push(row.ToCurrency, row, 1 / row.Rate);
  }
  return result;
}

function customRateOn(ranges: readonly CustomRateRange[] | undefined, date: string): number | null {
  const range = ranges?.find((r) => r.start <= date && (r.end === null || r.end >= date));
  return range ? range.rate : null;
}

/** Month-end rates with the user's own rate on the closing days it covers. */
export function withCustomMonthEndRates(
  rates: MonthEndRates,
  custom: CustomRates,
  currencies: readonly string[],
  months: readonly string[]
): MonthEndRates {
  if (custom.size === 0) return rates;
  const result = new Map(rates);
  for (const currency of currencies) {
    const ranges = custom.get(currency);
    if (!ranges) continue;
    const byMonth = new Map(rates.get(currency));
    for (const month of months) {
      const rate = customRateOn(ranges, monthEndDate(month));
      if (rate !== null) byMonth.set(month, rate);
    }
    result.set(currency, byMonth);
  }
  return result;
}

/** Daily rates that answer with the user's own rate on the days it covers. */
export function withCustomDailyRates(
  rates: DailyRates,
  custom: CustomRates,
  currencies: readonly string[]
): DailyRates {
  if (custom.size === 0) return rates;
  const result = new Map(rates);
  for (const currency of currencies) {
    const ranges = custom.get(currency);
    if (!ranges) continue;
    const series = rates.get(currency) ?? { dates: [], rates: [] };
    result.set(currency, { ...series, custom: ranges });
  }
  return result;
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
  /** The budget's currency (its storage scale applies to `book`). */
  budgetCurrency: string;
  monthKey: string;
  currentMonth: string;
  rates: MonthEndRates;
}): number {
  if (!input.foreignCurrency || input.monthKey >= input.currentMonth) return input.book;
  const rate = closingRate(input.rates, input.foreignCurrency, input.monthKey);
  return rate === null
    ? input.book
    : marketValue(input.native, rate, input.foreignCurrency, input.budgetCurrency);
}

// ---------------------------------------------------------------------------
// Daily charts (Accounts net worth, sparklines, dashboard cash balance)

/** currency → sorted sample dates and their rates (budget-currency units per unit). */
export type DailyRates = ReadonlyMap<
  string,
  { dates: string[]; rates: number[]; custom?: readonly CustomRateRange[] }
>;

export const NO_DAILY_RATES: DailyRates = new Map();

/** A sampled rate is used for at most this many days after its date. */
const MAX_RATE_AGE_DAYS = 35;

export function toDailyRates(byDate: ReadonlyMap<string, ReadonlyMap<string, number>>): DailyRates {
  const result = new Map<string, { dates: string[]; rates: number[] }>();
  for (const [currency, rates] of byDate) {
    const sorted = [...rates].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    result.set(currency, {
      dates: sorted.map(([date]) => date),
      rates: sorted.map(([, rate]) => rate),
    });
  }
  return result;
}

function addDaysISO(date: string, days: number): string {
  return formatDateISO(addDays(parseISO(date), days));
}

function daysBetween(from: string, to: string): number {
  return differenceInCalendarDays(parseISO(to), parseISO(from));
}

/**
 * The days a daily chart asks rates for, from `fromDate` up to yesterday:
 * every day up to ~2 months, every 7 days up to ~13 months, else each month
 * end. Keeps a 3-year chart at ~36 requests (cached per device after that).
 */
export function rateSampleDates(fromDate: string, today: string): string[] {
  const start = fromDate < RATE_HISTORY_START ? RATE_HISTORY_START : fromDate;
  const last = addDaysISO(today, -1);
  if (!start || start > last) return [];
  const span = daysBetween(start, last);
  const dates = new Set<string>();
  if (span <= 400) {
    const step = span <= 62 ? 1 : 7;
    for (let offset = 0; offset <= span; offset += step) dates.add(addDaysISO(start, offset));
  } else {
    dates.add(start);
    let month = start.slice(0, 7);
    while (monthEndDate(month) <= last) {
      dates.add(monthEndDate(month));
      const [y, m] = month.split('-').map(Number);
      month = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    }
  }
  dates.add(last);
  return [...dates].filter((date) => date >= RATE_HISTORY_START).sort();
}

/**
 * The rate on `date`: the user's own rate where one covers the day, else the
 * latest sampled rate on or before it, if it is recent enough.
 */
export function rateOnOrBefore(
  rates: DailyRates,
  currency: string | undefined,
  date: string
): number | null {
  const series = currency ? rates.get(currency) : undefined;
  const custom = customRateOn(series?.custom, date);
  if (custom !== null) return custom;
  if (!series || series.dates.length === 0) return null;
  let lo = 0;
  let hi = series.dates.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series.dates[mid] <= date) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found < 0 || daysBetween(series.dates[found], date) > MAX_RATE_AGE_DAYS) return null;
  return series.rates[found];
}
