import { useMemo } from 'react';
import { useSpaceQuery } from '@shared/api/useSpaceQuery';
import {
  monthEndDate,
  monthsWithClosingRates,
  NO_DAILY_RATES,
  NO_MONTH_END_RATES,
  rateFromQuote,
  rateSampleDates,
  toDailyRates,
  type DailyRates,
  type MonthEndRates,
} from '@entities/currency/lib/month-end-rates';
import { getTodayISO } from '@shared/lib/date-utils';

const CACHE_PREFIX = 'budgero:month-end-rates:v1';

type Quotes = Record<string, number>;

function cacheKey(base: string, date: string): string {
  return `${CACHE_PREFIX}:${base}:${date}`;
}

function readCache(base: string, date: string): Quotes {
  try {
    const raw = localStorage.getItem(cacheKey(base, date));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Quotes) : {};
  } catch {
    return {};
  }
}

function writeCache(base: string, date: string, quotes: Quotes): void {
  try {
    localStorage.setItem(cacheKey(base, date), JSON.stringify(quotes));
  } catch {
    /* storage full or blocked: the rates are fetched again next time */
  }
}

interface QuoteSource {
  fetchOfficialQuotes(
    currencies: string[],
    baseCurrency: string,
    rateDate: string
  ): Promise<{ date: string; quotes: Record<string, number> }>;
}

/**
 * Loads closing rates for `dates` (yyyy-MM-dd): currency → date → rate.
 * Closed days never change, so each day's quotes are kept in localStorage
 * and asked for only once per device. Stops at the first failed request
 * (offline, server without a rate source): the days without a rate then
 * fall back to booked values.
 */
export async function loadClosingRates(
  source: QuoteSource,
  baseCurrency: string,
  currencies: readonly string[],
  dates: readonly string[]
): Promise<Map<string, Map<string, number>>> {
  const result = new Map<string, Map<string, number>>();
  const wanted = currencies.filter((c) => c && c !== baseCurrency);
  if (!baseCurrency || wanted.length === 0) return result;

  for (const date of dates) {
    const quotes = readCache(baseCurrency, date);
    const missing = wanted.filter((c) => quotes[`${baseCurrency}${c}`] === undefined);
    if (missing.length > 0) {
      try {
        const fetched = await source.fetchOfficialQuotes(missing, baseCurrency, date);
        Object.assign(quotes, fetched.quotes);
        // Only store what can't change any more.
        if (date < getTodayISO()) writeCache(baseCurrency, date, quotes);
      } catch {
        break;
      }
    }
    for (const currency of wanted) {
      const rate = rateFromQuote(quotes[`${baseCurrency}${currency}`]);
      if (rate === null) continue;
      let byDate = result.get(currency);
      if (!byDate) {
        byDate = new Map();
        result.set(currency, byDate);
      }
      byDate.set(date, rate);
    }
  }
  return result;
}

/** Closing rates for `months`, keyed by month (yyyy-MM). */
export async function loadMonthEndRates(
  source: QuoteSource,
  baseCurrency: string,
  currencies: readonly string[],
  months: readonly string[]
): Promise<MonthEndRates> {
  const byDate = await loadClosingRates(source, baseCurrency, currencies, months.map(monthEndDate));
  const result = new Map<string, Map<string, number>>();
  for (const [currency, rates] of byDate) {
    result.set(
      currency,
      new Map([...rates].map(([date, rate]) => [date.slice(0, 7), rate] as const))
    );
  }
  return result;
}

/**
 * Closing rates (budget currency per unit) of `currencies` for every month of
 * `monthKeys` that has ended and that the rate source covers.
 */
export function useMonthEndRates(
  baseCurrency: string | null | undefined,
  currencies: readonly string[],
  monthKeys: readonly string[],
  currentMonth: string
): { rates: MonthEndRates; isLoading: boolean } {
  const base = baseCurrency ?? '';
  const wanted = useMemo(
    () => [...new Set(currencies.filter((c) => c && c !== base))].sort(),
    [currencies, base]
  );
  const months = useMemo(
    () => monthsWithClosingRates(monthKeys, currentMonth),
    [monthKeys, currentMonth]
  );
  const enabled = Boolean(base) && wanted.length > 0 && months.length > 0;
  const query = useSpaceQuery<MonthEndRates>({
    key: ['monthEndRates', base, wanted.join(','), months[0] ?? '', months.at(-1) ?? ''],
    enabled,
    staleTime: Infinity,
    retry: false,
    queryFn: (services) => loadMonthEndRates(services.currency, base, wanted, months),
  });
  return {
    rates: enabled ? (query.data ?? NO_MONTH_END_RATES) : NO_MONTH_END_RATES,
    isLoading: enabled && query.isLoading,
  };
}

/**
 * Closing rates of `currencies` on sampled days of [fromDate, today): every
 * day for short windows, weekly or monthly for long ones (see
 * rateSampleDates). Charts hold each rate until the next sample.
 */
export function useDailyRates(
  baseCurrency: string | null | undefined,
  currencies: readonly string[],
  fromDate: string,
  today: string
): { rates: DailyRates; isLoading: boolean } {
  const base = baseCurrency ?? '';
  const wanted = useMemo(
    () => [...new Set(currencies.filter((c) => c && c !== base))].sort(),
    [currencies, base]
  );
  const dates = useMemo(() => rateSampleDates(fromDate, today), [fromDate, today]);
  const enabled = Boolean(base) && wanted.length > 0 && dates.length > 0;
  const query = useSpaceQuery<DailyRates>({
    key: ['dailyRates', base, wanted.join(','), fromDate, today],
    enabled,
    staleTime: Infinity,
    retry: false,
    queryFn: async (services) =>
      toDailyRates(await loadClosingRates(services.currency, base, wanted, dates)),
  });
  return {
    rates: enabled ? (query.data ?? NO_DAILY_RATES) : NO_DAILY_RATES,
    isLoading: enabled && query.isLoading,
  };
}
