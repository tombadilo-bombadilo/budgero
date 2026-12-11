import type { DatabaseAdapter } from '../../database/interface.js';
import { allRows, run } from '../../database/sql.js';
import { scaledToDecimal } from '../../currencies/index.js';
import { TransactionQueries } from './queries.js';

/**
 * Transfers move money, they do not create or destroy it: both legs of a
 * transfer are worth the same in the budget currency. With two accounts in
 * different currencies (or two foreign legs on different dates) the legs'
 * own rates would value them differently, and the difference would be money
 * that Ready to Assign never sees. So one leg anchors the value and the other
 * takes it, at the rate the two amounts imply. That rate is derived, not a
 * user override: ExchangeRateOverride is left as it is, and every write that
 * re-values a leg balances the pair again instead.
 *
 * What the bank really charged for the exchange is not lost: the pinned leg's
 * account is later trued up to the market rate by the account revaluation
 * (account_revaluations), which is the "Currency rate changes" part of Ready
 * to Assign.
 *
 * Anchor: the leg in the budget currency (its value is a fact). With two
 * foreign legs: the one leg with a rate the user set (ExchangeRateOverride),
 * otherwise the sending leg.
 */

interface PairLegRow {
  ID: number;
  TransferID: string;
  AccountID: number;
  Date: string;
  Currency: string;
  BudgetCurrency: string;
  InflowNative: number | null;
  OutflowNative: number | null;
  InflowConverted: number;
  OutflowConverted: number;
  ExchangeRate: number | null;
  ExchangeRateOverride: boolean | number;
}

export type TransferBalanceScope =
  { transferIds: readonly string[] } | { accountIds: readonly number[] } | { budgetId: number };

const CHUNK = 400;

const isPairKey = (transferId: unknown): transferId is string =>
  typeof transferId === 'string' && transferId !== '' && !transferId.startsWith('split_transfer_');

const chunks = <T>(values: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += CHUNK) out.push(values.slice(i, i + CHUNK));
  return out;
};

/** Pair keys in scope whose two legs differ in budget value (a superset is fine). */
function unbalancedKeys(db: DatabaseAdapter, scope: TransferBalanceScope): string[] {
  if ('transferIds' in scope) return [...new Set(scope.transferIds.filter(isPairKey))];

  const unequal = `
    t.TransferID IS NOT NULL AND t.TransferID != ''
    AND t.TransferID NOT GLOB 'split_transfer_*'
    AND (t.InflowConverted + t.OutflowConverted) != (p.InflowConverted + p.OutflowConverted)`;
  if ('budgetId' in scope) {
    return allRows<{ TransferID: string }>(
      db,
      `SELECT DISTINCT t.TransferID
         FROM transactions t
         JOIN transactions p ON p.TransferID = t.TransferID AND p.ID != t.ID
        WHERE t.BudgetID = ? AND ${unequal}`,
      scope.budgetId
    ).map((row) => row.TransferID);
  }
  const ids = [...new Set(scope.accountIds.filter((id) => Number.isInteger(id) && id > 0))];
  const keys = new Set<string>();
  for (const chunk of chunks(ids)) {
    const rows = allRows<{ TransferID: string }>(
      db,
      `SELECT DISTINCT t.TransferID
         FROM transactions t
         JOIN transactions p ON p.TransferID = t.TransferID AND p.ID != t.ID
        WHERE t.AccountID IN (${chunk.map(() => '?').join(', ')}) AND ${unequal}`,
      ...chunk
    );
    for (const row of rows) keys.add(row.TransferID);
  }
  return [...keys];
}

const nativeOut = (leg: PairLegRow) => Number(leg.OutflowNative ?? leg.OutflowConverted ?? 0);
const nativeIn = (leg: PairLegRow) => Number(leg.InflowNative ?? leg.InflowConverted ?? 0);
const isSending = (leg: PairLegRow) => nativeOut(leg) > 0 || Number(leg.OutflowConverted) > 0;
const budgetValue = (leg: PairLegRow) =>
  Number(leg.InflowConverted || 0) + Number(leg.OutflowConverted || 0);

/**
 * For every two-leg transfer in scope whose legs differ in budget value: give
 * the non-anchor leg the anchor's value, then recalculate the balances (and
 * split lines) of the accounts whose rows changed. Call it inside the
 * caller's DB transaction, after the rows it should look at are written.
 * Returns the IDs of the transactions it changed.
 */
export function balanceTransferPairs(db: DatabaseAdapter, scope: TransferBalanceScope): number[] {
  const keys = unbalancedKeys(db, scope);
  if (keys.length === 0) return [];

  const changed: number[] = [];
  const accounts = new Set<number>();
  for (const chunk of chunks(keys)) {
    const rows = allRows<PairLegRow>(
      db,
      `SELECT t.ID, t.TransferID, t.AccountID, t.Date, a.Currency,
              b.DisplayCurrency AS BudgetCurrency,
              t.InflowNative, t.OutflowNative, t.InflowConverted, t.OutflowConverted,
              t.ExchangeRate, t.ExchangeRateOverride
         FROM transactions t
         JOIN accounts a ON a.ID = t.AccountID
         JOIN budgets b ON b.ID = t.BudgetID
        WHERE t.TransferID IN (${chunk.map(() => '?').join(', ')})
        ORDER BY t.TransferID, t.ID`,
      ...chunk
    );
    const byKey = new Map<string, PairLegRow[]>();
    for (const row of rows) {
      const group = byKey.get(row.TransferID);
      if (group) group.push(row);
      else byKey.set(row.TransferID, [row]);
    }

    for (const legs of byKey.values()) {
      if (legs.length !== 2) continue;
      const [first, second] = legs;
      const firstForeign = first.Currency !== first.BudgetCurrency;
      const secondForeign = second.Currency !== second.BudgetCurrency;
      // Two legs in the budget currency are worth their own amounts.
      if (!firstForeign && !secondForeign) continue;

      const firstOverride = Boolean(first.ExchangeRateOverride);
      const secondOverride = Boolean(second.ExchangeRateOverride);
      let anchor: PairLegRow;
      if (firstForeign !== secondForeign) anchor = firstForeign ? second : first;
      else if (firstOverride !== secondOverride) anchor = firstOverride ? first : second;
      else anchor = isSending(first) ? first : second;
      const pinned = anchor === first ? second : first;

      const value = budgetValue(anchor);
      const pinnedNative = nativeIn(pinned) + nativeOut(pinned);
      if (!(value > 0) || !(pinnedNative > 0)) continue;
      if (budgetValue(pinned) === value) continue;

      const receives = nativeIn(pinned) > 0;
      const rate =
        scaledToDecimal(value, pinned.BudgetCurrency) /
        scaledToDecimal(pinnedNative, pinned.Currency);
      if (!Number.isFinite(rate) || rate <= 0) continue;
      run(
        db,
        `UPDATE transactions
            SET InflowConverted = ?, OutflowConverted = ?, ExchangeRate = ?,
                ConversionPending = 0
          WHERE ID = ?`,
        receives ? value : 0,
        receives ? 0 : value,
        rate,
        pinned.ID
      );
      changed.push(pinned.ID);
      accounts.add(pinned.AccountID);
    }
  }

  if (accounts.size > 0) {
    const queries = new TransactionQueries(db);
    queries.recalculateBalancesForAccounts([...accounts]);
    queries.resyncSplitLinesForAccounts([...accounts]);
  }
  return changed;
}
