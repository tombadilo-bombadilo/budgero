import type { Account } from '@budgero/core/browser';
import { eachDayOfInterval } from 'date-fns';
import { formatDate as format } from '@shared/lib/date-format';
import {
  marketValue,
  NO_DAILY_RATES,
  rateOnOrBefore,
  type DailyRates,
} from '@entities/currency/lib/month-end-rates';

/**
 * Daily account values in the budget currency, the one rule behind every
 * daily balance chart (Accounts net worth, account sparklines, dashboard cash
 * balance):
 *
 * - An account in the budget currency is worth its booked balance.
 * - A foreign-currency or crypto account is worth its own-currency balance
 *   at that day's rate: today's rate (implied by its stored balances) from
 *   today on, a sampled closing rate for past days. Where no rate is known
 *   (before March 2024, offline) it falls back to the booked balance plus
 *   the dated "Currency rate changes".
 */

export type ValuedAccount = Pick<Account, 'ID' | 'Type' | 'BalanceNative' | 'BalanceConverted'> &
  Partial<Pick<Account, 'Currency'>>;

/** Per-day (or collapsed pre-window) ledger aggregate of one account. */
export interface ValuedLedgerRow {
  AccountId: number;
  Date: string;
  /** Budget-currency net, at the stored rates. */
  Net: number;
  /** Own-currency net. */
  NetNative: number;
}

export interface ValuedRevaluation {
  AccountID: number;
  Date: string;
  DeltaConverted: number;
}

export interface DailyValuation {
  budgetCurrency: string;
  rates: DailyRates;
  /** yyyy-MM-dd of today. */
  today: string;
}

export interface ValuedDailyBalances {
  /** yyyy-MM-dd, every day of the window. */
  dates: string[];
  /** Account ID → value on each of `dates` (stored budget-currency units). */
  byAccount: Map<number, number[]>;
  /** Account ID → first date with any row (to skip empty leading days). */
  firstDate: Map<number, string>;
}

const NO_VALUATION: DailyValuation = { budgetCurrency: '', rates: NO_DAILY_RATES, today: '' };

export function valueDailyBalances(
  accounts: readonly ValuedAccount[],
  rows: readonly ValuedLedgerRow[],
  revaluations: readonly ValuedRevaluation[],
  start: Date,
  end: Date,
  valuation: DailyValuation = NO_VALUATION
): ValuedDailyBalances {
  const dates =
    start > end ? [] : eachDayOfInterval({ start, end }).map((day) => format(day, 'yyyy-MM-dd'));

  type Step = { date: string; book: number; native: number };
  const stepsByAccount = new Map<number, Step[]>();
  const push = (accountId: number, step: Step) => {
    const list = stepsByAccount.get(accountId);
    if (list) list.push(step);
    else stepsByAccount.set(accountId, [step]);
  };
  for (const row of rows) {
    push(row.AccountId, { date: row.Date, book: row.Net, native: row.NetNative });
  }
  for (const row of revaluations) {
    push(row.AccountID, { date: row.Date.slice(0, 10), book: row.DeltaConverted, native: 0 });
  }

  const byAccount = new Map<number, number[]>();
  const firstDate = new Map<number, string>();
  for (const account of accounts) {
    const steps = (stepsByAccount.get(account.ID) ?? []).sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : 0
    );
    if (steps.length > 0) firstDate.set(account.ID, steps[0].date);

    const currency = account.Currency ?? '';
    const foreign = Boolean(currency) && currency !== valuation.budgetCurrency;
    const nativeNow = account.BalanceNative ?? 0;
    // Today's rate in stored units: converted / native as stored on the account.
    const impliedRate =
      foreign && nativeNow !== 0 && account.BalanceConverted != null
        ? account.BalanceConverted / nativeNow
        : null;

    let book = 0;
    let native = 0;
    let index = 0;
    const values: number[] = [];
    for (const date of dates) {
      while (index < steps.length && steps[index].date <= date) {
        book += steps[index].book;
        native += steps[index].native;
        index += 1;
      }
      let value = book;
      if (foreign) {
        if (valuation.today && date >= valuation.today) {
          if (impliedRate !== null) value = Math.round(native * impliedRate);
        } else {
          const rate = rateOnOrBefore(valuation.rates, currency, date);
          if (rate !== null) value = marketValue(native, rate, currency, valuation.budgetCurrency);
        }
      }
      values.push(value);
    }
    byAccount.set(account.ID, values);
  }
  return { dates, byAccount, firstDate };
}
