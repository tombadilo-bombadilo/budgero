import type { Account, BalanceHistoryRow } from '@budgero/core/browser';
import {
  eachMonthOfInterval,
  startOfDay,
  isBefore,
  parseISO,
  startOfMonth,
  subMonths,
} from 'date-fns';
import { formatDate as format } from '@shared/lib/date-format';
import { LIABILITY_ACCOUNT_TYPES } from '@entities/account/model/accountTypes';
import { splitLiabilityBalance } from '@entities/account/lib/liability-balance';
import { groupTransactionsByAccount, type HistoryTransaction } from '@entities/account/lib/history';
import { valueAtMonthEnd, type MonthEndRates } from '@entities/currency/lib/month-end-rates';
import {
  valueDailyBalances,
  type DailyValuation,
  type ValuedLedgerRow,
} from '@entities/account/lib/valued-balances';

// The two account-page series (daily net worth, monthly asset/liability mix).
// The math is unchanged from when the hooks folded every transaction of the
// budget; they now feed it per-day / per-month aggregates of the same rows
// (`getBalanceHistoryRows`), which give the same sums on every date.

export type HistoryLedgerRow = HistoryTransaction & {
  AccountId: number;
  /** Net in the account's own currency (monthly asset history only). */
  NativeNet?: number;
};

type SeriesAccount = Pick<Account, 'ID' | 'Type' | 'BalanceNative' | 'BalanceConverted'> &
  Partial<Pick<Account, 'Currency'>>;

export interface NetWorthPoint {
  date: string;
  netWorth: number;
  totalAssets: number;
  totalLiabilities: number;
  /** Value per account Type (liabilities as the amount owed, negative when in credit). */
  byType?: Record<string, number>;
}

/** All amounts are integer milliunits (sums of stored transaction amounts). */
export interface MonthlyAssetPoint {
  month: string; // YYYY-MM format
  label: string; // Display label like "Jan '24"
  // Assets
  cash: number;
  investments: number;
  crypto: number;
  retirement: number;
  realEstate: number;
  otherAssets: number;
  // Liabilities (the amount owed is positive for stacking, a credit negative)
  credit: number;
  loans: number;
  // Totals
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
}

export interface RevaluationLedgerRow {
  AccountID: number;
  Date: string;
  DeltaConverted: number;
}

const ACCOUNT_TYPE_CATEGORY: Record<string, string> = {
  Checking: 'cash',
  Savings: 'cash',
  Cash: 'cash',
  Credit: 'credit',
  Loan: 'loans',
  Mortgage: 'loans',
  'Real Estate': 'realEstate',
  'Other Asset': 'otherAssets',
  Investment: 'investments',
  Crypto: 'crypto',
  Retirement: 'retirement',
};

/** Aggregated rows in the shape the series math reads (net as the inflow). */
export function balanceRowsToLedger(rows: BalanceHistoryRow[]): HistoryLedgerRow[] {
  return rows.map((row) => ({
    AccountId: row.AccountId,
    Date: row.Date,
    InflowConverted: row.Net,
    OutflowConverted: 0,
    NativeNet: row.NetNative,
  }));
}

/** The yyyy-MM keys of the monthly asset window (oldest first). */
export function monthlyAssetMonthKeys(months: number, now = new Date()): string[] {
  return eachMonthOfInterval({ start: subMonths(startOfMonth(now), months - 1), end: now }).map(
    (month) => format(month, 'yyyy-MM')
  );
}

/**
 * `now` minus `periodMonths`. Whole months step by calendar month (the
 * last day of a shorter month: 3 months before 31 May is 28 February); a
 * fraction (1W = 7/30) steps by days, since subMonths drops fractions.
 */
export function periodStart(periodMonths: number, now = new Date()): Date {
  const whole = Math.trunc(periodMonths);
  const start = subMonths(now, whole);
  const days = Math.round((periodMonths - whole) * 30);
  if (days > 0) start.setDate(start.getDate() - days);
  return start;
}

/** First day (yyyy-MM-dd) of the daily net-worth window for `periodMonths`. */
export function netWorthWindowStart(periodMonths: number, now = new Date()): string {
  return format(periodStart(periodMonths, now), 'yyyy-MM-dd');
}

/** First day (yyyy-MM-dd) of the monthly asset window for `months`. */
export function monthlyAssetWindowStart(months: number, now = new Date()): string {
  return format(subMonths(startOfMonth(now), months - 1), 'yyyy-MM-dd');
}

/**
 * Daily net worth over the last `periodMonths` months, each account valued
 * by `valueDailyBalances` (booked balance plus rate changes; foreign and
 * crypto accounts at the day's rate where known). An overpaid card or loan
 * counts as an asset.
 */
export function buildNetWorthHistory(
  accounts: SeriesAccount[],
  allTransactions: HistoryLedgerRow[],
  revaluations: RevaluationLedgerRow[],
  periodMonths: number,
  valuation?: DailyValuation
): NetWorthPoint[] {
  const endDate = new Date();
  const startDate = periodStart(periodMonths, endDate);

  const rows: ValuedLedgerRow[] = allTransactions.map((tx) => {
    const net = (tx.InflowConverted || 0) - (tx.OutflowConverted || 0);
    return { AccountId: tx.AccountId, Date: tx.Date, Net: net, NetNative: tx.NativeNet ?? net };
  });
  const { dates, byAccount } = valueDailyBalances(
    accounts,
    rows,
    revaluations,
    startOfDay(startDate),
    startOfDay(endDate),
    valuation
  );

  const points: NetWorthPoint[] = dates.map((date, index) => {
    let totalAssets = 0;
    let totalLiabilities = 0;
    const byType: Record<string, number> = {};
    for (const account of accounts) {
      const balance = byAccount.get(account.ID)?.[index] ?? 0;
      const type = account.Type || '';
      if (LIABILITY_ACCOUNT_TYPES.has(type)) {
        const { owed, credit } = splitLiabilityBalance(balance);
        totalLiabilities += owed;
        totalAssets += credit;
        byType[type] = (byType[type] ?? 0) + owed - credit;
      } else {
        totalAssets += balance;
        byType[type] = (byType[type] ?? 0) + balance;
      }
    }
    return {
      date,
      netWorth: totalAssets - totalLiabilities,
      totalAssets,
      totalLiabilities,
      byType,
    };
  });

  return points.filter((point) => point.totalAssets !== 0 || point.totalLiabilities !== 0);
}

/** Closing-rate valuation of foreign-currency and crypto accounts. */
export interface MonthlyAssetValuation {
  budgetCurrency: string;
  rates: MonthEndRates;
  /** yyyy-MM of today: this month uses today's balance. */
  currentMonth: string;
}

/**
 * Month-end balances by asset/liability class for the last `months` months,
 * with the revaluation journal applied on the day each row landed. With a
 * `valuation`, a foreign-currency or crypto account is worth its own-currency
 * balance at the month's closing rate where one is known.
 */
export function buildMonthlyAssetHistory(
  accounts: SeriesAccount[],
  allTransactions: HistoryLedgerRow[],
  revaluations: RevaluationLedgerRow[],
  months: number,
  valuation?: MonthlyAssetValuation
): MonthlyAssetPoint[] {
  const endDate = new Date();
  const startDate = subMonths(startOfMonth(endDate), months - 1);

  const monthDates = eachMonthOfInterval({ start: startDate, end: endDate });

  const transactionsByAccount = groupTransactionsByAccount(allTransactions);

  const revaluationsByAccount = new Map<number, { Date: string; DeltaConverted: number }[]>();
  for (const row of revaluations) {
    const list = revaluationsByAccount.get(row.AccountID);
    if (list) list.push(row);
    else revaluationsByAccount.set(row.AccountID, [row]);
  }

  const accountById = new Map(accounts.map((account) => [account.ID, account]));

  const getAccountBalanceAtEndOfMonth = (accountId: number, monthEnd: Date): number => {
    const accountTransactions = transactionsByAccount.get(accountId) || [];

    // Sum all transactions up to and including this month. Amounts are
    // integer milliunits, so the sum is exact — no rounding needed.
    const flows = accountTransactions
      .filter((tx) => !isBefore(monthEnd, parseISO(tx.Date)))
      .reduce((acc, tx) => acc + (tx.InflowConverted || 0) - (tx.OutflowConverted || 0), 0);

    // Transactions carry write-time rates; the revaluation journal trues the
    // converted balance to market rates, stepping on the day each row landed.
    const revalued = (revaluationsByAccount.get(accountId) || [])
      .filter((row) => !isBefore(monthEnd, parseISO(row.Date)))
      .reduce((acc, row) => acc + row.DeltaConverted, 0);

    const book = flows + revalued;
    const account = accountById.get(accountId);
    const currency = account?.Currency;
    if (!valuation || !currency || currency === valuation.budgetCurrency) return book;
    const native = accountTransactions
      .filter((tx) => !isBefore(monthEnd, parseISO(tx.Date)))
      .reduce((acc, tx) => acc + (tx.NativeNet ?? 0), 0);
    return valueAtMonthEnd({
      book,
      native,
      foreignCurrency: currency,
      budgetCurrency: valuation.budgetCurrency,
      monthKey: format(monthEnd, 'yyyy-MM'),
      currentMonth: valuation.currentMonth,
      rates: valuation.rates,
    });
  };

  const monthlyData: MonthlyAssetPoint[] = monthDates.map((monthDate) => {
    const monthStr = format(monthDate, 'yyyy-MM');
    const monthLabel = format(monthDate, "MMM ''yy");

    const nextMonth = new Date(monthDate);
    nextMonth.setMonth(nextMonth.getMonth() + 1);
    nextMonth.setDate(0); // Last day of current month

    const categoryTotals: Record<string, number> = {
      cash: 0,
      investments: 0,
      crypto: 0,
      retirement: 0,
      realEstate: 0,
      otherAssets: 0,
      credit: 0,
      loans: 0,
    };

    let totalLiabilities = 0;
    let overpaid = 0;
    for (const account of accounts) {
      const category = ACCOUNT_TYPE_CATEGORY[account.Type || ''] || 'otherAssets';
      const balance = getAccountBalanceAtEndOfMonth(account.ID, nextMonth);

      // For liabilities, store the amount owed as positive for chart stacking
      if (LIABILITY_ACCOUNT_TYPES.has(account.Type || '')) {
        const { owed, credit } = splitLiabilityBalance(balance);
        totalLiabilities += owed;
        overpaid += credit;
        categoryTotals[category] += owed - credit;
      } else {
        categoryTotals[category] += balance;
      }
    }

    const totalAssets =
      categoryTotals.cash +
      categoryTotals.investments +
      categoryTotals.crypto +
      categoryTotals.retirement +
      categoryTotals.realEstate +
      categoryTotals.otherAssets +
      overpaid;

    return {
      month: monthStr,
      label: monthLabel,
      cash: categoryTotals.cash,
      investments: categoryTotals.investments,
      crypto: categoryTotals.crypto,
      retirement: categoryTotals.retirement,
      realEstate: categoryTotals.realEstate,
      otherAssets: categoryTotals.otherAssets,
      credit: categoryTotals.credit,
      loans: categoryTotals.loans,
      totalAssets,
      totalLiabilities,
      netWorth: totalAssets - totalLiabilities,
    };
  });

  return monthlyData.filter((point) => point.totalAssets !== 0 || point.totalLiabilities !== 0);
}
