import { DatabaseAdapter } from '../../database/interface.js';
import { allRows, getRow } from '../../database/sql.js';
import { TransactionQueries } from '../transactions/queries.js';
import { isPinnedMirror } from '../transactions/split-service.js';

/** SQLite bind-parameter chunk (as in the transaction queries). */
const CHUNK = 500;

const placeholders = (values: unknown[]) => values.map(() => '?').join(', ');

const validIds = (ids: readonly unknown[]): number[] => [
  ...new Set(ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)),
];

/**
 * Read-only checks for "would a v1.18 build apply this op differently?".
 *
 * Several existing op codes kept their name and args but changed what they do
 * to the data in specific situations (split parents, split-transfer mirrors,
 * categories that still hold transactions, ...). Builds that only know
 * mutation format 2 run the old code, so a call that hits one of those
 * situations would leave their database different from ours. The app asks
 * these checks on the originating device, before the op runs, and stamps such
 * calls with mutation format 3: format-2 builds then stop with "update
 * required" instead of applying them the old way.
 *
 * Every check answers for the database as it is NOW (before the op), errs
 * towards true when unsure, and never writes.
 */
export class LegacyReplayService {
  private readonly queries: TransactionQueries;

  constructor(private readonly db: DatabaseAdapter) {
    this.queries = new TransactionQueries(db);
  }

  /**
   * Edits of a split parent's amount, date, account or rate now also rescale
   * its lines and move / re-convert its mirror rows (A4, A19, A20); older
   * builds update the parent alone.
   */
  isSplitParent(transactionId: number): boolean {
    return this.queries.getSplitsForTransaction(Number(transactionId)).length > 0;
  }

  /**
   * Replacing or clearing a split parent's lines deletes its existing mirror
   * rows. Older builds do that without fixing the target accounts' balances
   * (A3) and only find mirrors keyed by the parent's current date.
   */
  hasSplitMirrors(transactionId: number): boolean {
    return this.queries.getSplitMirrorTransactions(Number(transactionId)).length > 0;
  }

  /**
   * A split parent with a pinned mirror (a transfer line whose received
   * amount was entered, TransferRateOverride): edits of the parent's amount,
   * date, account or rate now keep that mirror's amounts, and copies take
   * them over; v1.21 builds convert the mirror again at market rates.
   */
  hasPinnedSplitMirrors(transactionIds: readonly number[]): boolean {
    return validIds(transactionIds).some((id) =>
      this.queries.getSplitMirrorTransactions(id).some(isPinnedMirror)
    );
  }

  /** A split mirror row with an entered (pinned) amount: rate edits now keep its native amount. */
  isPinnedSplitMirror(transactionId: number): boolean {
    const row = this.queries.getTransactionByID(Number(transactionId));
    return Boolean(row?.TransferID?.startsWith('split_transfer_') && isPinnedMirror(row));
  }

  /**
   * Split mirror groups of exactly two rows in different currencies in the
   * budget: older builds take them for a cross-currency transfer pair, so
   * custom-rate changes re-rate them as one; this build skips them.
   */
  budgetHasSplitMirrorPairs(budgetId: number): boolean {
    return Boolean(
      getRow(
        this.db,
        `SELECT 1 AS Found FROM transactions t JOIN accounts a ON a.ID = t.AccountID
          WHERE t.BudgetID = ? AND t.TransferID GLOB 'split_transfer_*'
          GROUP BY t.TransferID
          HAVING COUNT(*) = 2 AND MIN(a.Currency) != MAX(a.Currency)
          LIMIT 1`,
        Number(budgetId)
      )
    );
  }

  /** A transfer ID naming a split's two-mirror group (older builds rate it as a transfer). */
  isSplitMirrorPairKey(transferId: string): boolean {
    return (
      String(transferId).startsWith('split_transfer_') &&
      this.queries.getTransactionsByTransferID(String(transferId)).length === 2
    );
  }

  /**
   * A split mirror whose parent has exactly one other mirror: older builds
   * treat the two as a transfer pair when one is edited (payees cleared, the
   * other's amount mirrored or its rate flag set); this build leaves the
   * sibling alone.
   */
  isSplitMirrorPair(transactionId: number): boolean {
    const row = this.queries.getTransactionByID(Number(transactionId));
    const key = row?.TransferID ?? '';
    if (!key.startsWith('split_transfer_')) return false;
    return this.queries.getTransactionsByTransferID(key).length === 2;
  }

  /**
   * Split lines with both a category and a transfer account (a line to an
   * off-budget account): v1.21 builds refuse to save such lines.
   */
  hasCategorizedTransferLines(transactionIds: readonly number[]): boolean {
    return validIds(transactionIds).some((id) =>
      this.queries
        .getSplitsForTransaction(id)
        .some((line) => line.CategoryID != null && line.TransferAccountID != null)
    );
  }

  /** Categorized split lines transfer to this account (its on-budget switch now clears them). */
  accountHasCategorizedTransferLines(accountId: number): boolean {
    return Boolean(
      getRow(
        this.db,
        `SELECT 1 AS Found FROM transaction_splits
          WHERE TransferAccountID = ? AND CategoryID IS NOT NULL LIMIT 1`,
        Number(accountId)
      )
    );
  }

  /**
   * Outflow split lines from `accountId` that pay an on-budget loan or
   * mortgage (`targets`: the outflow lines' transfer accounts): from format 11
   * they count as spending in the loan's linked category; older builds save
   * them as plain transfers.
   */
  paysOnBudgetLoans(accountId: number, targets: readonly unknown[]): boolean {
    const ids = validIds(targets);
    if (!ids.length) return false;
    return Boolean(
      getRow(
        this.db,
        `SELECT 1 AS Found FROM accounts pa JOIN accounts ta ON ta.ID IN (${placeholders(ids)})
          WHERE pa.ID = ? AND pa.OnBudget = TRUE AND LOWER(pa.Type) NOT IN ('loan', 'mortgage')
            AND ta.OnBudget = TRUE AND LOWER(ta.Type) IN ('loan', 'mortgage') LIMIT 1`,
        ...ids,
        Number(accountId)
      )
    );
  }

  /** Saved split parents among `transactionIds` with such payments (their copies follow the rule). */
  splitsPayOnBudgetLoans(transactionIds: readonly unknown[]): boolean {
    return validIds(transactionIds).some((id) => {
      const parent = this.queries.getTransactionByID(id);
      const targets = this.queries
        .getSplitsForTransaction(id)
        .filter((line) => line.OutflowConverted > 0 || (line.OutflowNative ?? 0) > 0)
        .map((line) => line.TransferAccountID);
      return Boolean(parent && this.paysOnBudgetLoans(parent.AccountID, targets));
    });
  }

  /**
   * Split parents with a line to an on-budget loan or mortgage that an edit
   * of theirs (amount, date, rate) counts again: lines in a category
   * (format 11). A move to another account (`moved`) can also start or end
   * the rule, so there any line to one counts.
   */
  loanLinesFollow(transactionIds: readonly unknown[], moved = false): boolean {
    return validIds(transactionIds).some((id) =>
      Boolean(
        getRow(
          this.db,
          `SELECT 1 AS Found FROM transaction_splits s JOIN accounts a ON a.ID = s.TransferAccountID
            WHERE s.TransactionID = ? ${moved ? '' : 'AND s.CategoryID IS NOT NULL'}
              AND a.OnBudget = TRUE AND LOWER(a.Type) IN ('loan', 'mortgage') LIMIT 1`,
          id
        )
      )
    );
  }

  /**
   * Saving a split parent's lines now keeps the existing mirror row of each
   * transfer line whose target account is unchanged (same ID, status,
   * provenance) and updates it in place; v1.20 and older delete and re-insert
   * every mirror under new IDs. Differs as soon as one existing mirror lies in
   * an account the new lines transfer to (see matchMirrors).
   */
  splitSaveKeepsMirrors(transactionId: number, transferTargets: number[]): boolean {
    if (!transferTargets.length) return false;
    const targets = new Set(transferTargets.map(Number));
    return this.queries
      .getSplitMirrorTransactions(Number(transactionId))
      .some((mirror) => targets.has(Number(mirror.AccountID)));
  }

  /**
   * True when deleting `ids` removes a different set of rows than older
   * builds remove (their getTransactionsForDelete: the rows, plus every row
   * sharing a TransferID, plus a split parent's mirrors keyed by its CURRENT
   * date). The current code differs in two cases only:
   *  - a split-transfer mirror whose parent still exists (and is not itself a
   *    transfer leg) now takes the parent and all its mirrors with it (A21);
   *  - a split parent's mirrors keyed by an older parent date are now found.
   * Both are checked set-wise (a few queries per 500 ids, whatever the size of
   * the selection), without building either delete set.
   */
  deleteDiffersFromLegacy(ids: number[]): boolean {
    const requested = validIds(ids);
    if (!requested.length) return false;
    const rows = this.queries.getTransactionsByIDs(requested);
    const selected = new Set(rows.map((row) => Number(row.ID)));
    const parentIds = validIds(
      rows.map((row) => /^split_transfer_(\d+)_/.exec(row.TransferID ?? '')?.[1])
    ).filter((parentId) => !selected.has(parentId));
    if (this.queries.getTransactionsByIDs(parentIds).some((parent) => !parent.TransferID)) {
      return true;
    }
    const parents = rows.filter((row) => !row.TransferID).map((row) => Number(row.ID));
    for (let index = 0; index < parents.length; index += CHUNK) {
      const chunk = parents.slice(index, index + CHUNK);
      // A mirror of the parent (TransferID split_transfer_<id>_*, range + GLOB
      // so the TransferID index is used) under a key other than its current date.
      const row = getRow<{ Found: number }>(
        this.db,
        `SELECT 1 AS Found FROM transactions t
          WHERE t.ID IN (${placeholders(chunk)})
            AND EXISTS (SELECT 1 FROM transaction_splits s
                         WHERE s.TransactionID = t.ID AND s.TransferAccountID)
            AND EXISTS (SELECT 1 FROM transactions m
                         WHERE m.TransferID != ''
                           AND m.TransferID >= 'split_transfer_' || t.ID || '_'
                           AND m.TransferID < 'split_transfer_' || t.ID || '\`'
                           AND m.TransferID GLOB 'split_transfer_' || t.ID || '_*'
                           AND m.TransferID != 'split_transfer_' || t.ID || '_' || t.Date)
          LIMIT 1`,
        ...chunk
      );
      if (row) return true;
    }
    return false;
  }

  /**
   * Rate re-conversions now bring split lines back in step with their
   * parents in the affected accounts (resyncSplitLinesForAccounts); older
   * builds leave lines that are out of step as they are.
   */
  hasSplitLinesOutOfStep(accountIds: number[]): boolean {
    const ids = validIds(accountIds);
    for (let index = 0; index < ids.length; index += CHUNK) {
      const chunk = ids.slice(index, index + CHUNK);
      if (this.splitLinesOutOfStep(`t.AccountID IN (${placeholders(chunk)})`, chunk)) return true;
    }
    return false;
  }

  /** hasSplitLinesOutOfStep for every account of the budget. */
  budgetHasSplitLinesOutOfStep(budgetId: number): boolean {
    return this.splitLinesOutOfStep('t.BudgetID = ?', [budgetId]);
  }

  /**
   * Whether a split parent matching `where` has lines that linesOutOfStep
   * would rescale, in one aggregate query: the lines' converted net differs
   * from the parent's, or (when every line has native amounts) their native
   * net differs from the parent's native net (native falling back to converted
   * per side).
   */
  private splitLinesOutOfStep(where: string, params: unknown[]): boolean {
    const row = getRow<{ Found: number }>(
      this.db,
      `SELECT 1 AS Found
         FROM transactions t
         JOIN (SELECT TransactionID,
                      SUM(COALESCE(InflowConverted, 0) - COALESCE(OutflowConverted, 0)) AS Converted,
                      SUM(COALESCE(InflowNative, 0) - COALESCE(OutflowNative, 0)) AS Native,
                      SUM(InflowNative IS NULL AND OutflowNative IS NULL) AS NoNative
                 FROM transaction_splits
                GROUP BY TransactionID) s ON s.TransactionID = t.ID
        WHERE ${where}
          AND (s.Converted != COALESCE(t.InflowConverted, 0) - COALESCE(t.OutflowConverted, 0)
            OR (s.NoNative = 0
                AND s.Native != COALESCE(t.InflowNative, t.InflowConverted, 0)
                              - COALESCE(t.OutflowNative, t.OutflowConverted, 0)))
        LIMIT 1`,
      ...params
    );
    return Boolean(row);
  }

  /**
   * Whether any of these accounts' stored balances (account totals or the
   * last running balance) disagree with their rows. Writes that create split
   * mirrors now recalculate the mirror accounts in full, which repairs such
   * drift (left by older builds, A3); older builds adjust the stored values
   * incrementally and keep it. Drift in the middle of a ledger only is not
   * checked (no write path is known to leave it).
   */
  accountsOutOfBalance(accountIds: number[]): boolean {
    const ids = validIds(accountIds);
    for (let index = 0; index < ids.length; index += CHUNK) {
      const chunk = ids.slice(index, index + CHUNK);
      const row = getRow<{ Found: number }>(
        this.db,
        `WITH sums AS (
           SELECT a.ID, a.BalanceNative, a.BalanceConverted,
                  COALESCE((SELECT SUM(COALESCE(t.InflowNative, 0) - COALESCE(t.OutflowNative, 0))
                              FROM transactions t WHERE t.AccountID = a.ID), 0) AS Native,
                  COALESCE((SELECT SUM(COALESCE(t.InflowConverted, 0) - COALESCE(t.OutflowConverted, 0))
                              FROM transactions t WHERE t.AccountID = a.ID), 0) AS Converted,
                  COALESCE((SELECT SUM(r.DeltaConverted) FROM account_revaluations r
                             WHERE r.AccountID = a.ID), 0) AS Revalued,
                  (SELECT t.ID FROM transactions t WHERE t.AccountID = a.ID
                    ORDER BY t.Date DESC, t.ID DESC LIMIT 1) AS LastID
             FROM accounts a
            WHERE a.ID IN (${placeholders(chunk)}))
         SELECT 1 AS Found
           FROM sums
           LEFT JOIN transactions last ON last.ID = sums.LastID
          WHERE sums.BalanceNative IS NOT sums.Native
             -- older builds add to COALESCE(BalanceConverted, BalanceNative)
             OR COALESCE(sums.BalanceConverted, sums.BalanceNative) IS NOT sums.Converted + sums.Revalued
             OR (last.ID IS NOT NULL
                 AND (last.RunningBalanceNative IS NOT sums.Native
                   OR last.RunningBalanceConverted IS NOT sums.Converted))
          LIMIT 1`,
        ...chunk
      );
      if (row) return true;
    }
    return false;
  }

  /** Accounts that the transfer lines of these split parents point at. */
  splitTransferTargets(transactionIds: number[]): number[] {
    const ids = validIds(transactionIds);
    const targets: number[] = [];
    for (let index = 0; index < ids.length; index += CHUNK) {
      const chunk = ids.slice(index, index + CHUNK);
      targets.push(
        ...allRows<{ TransferAccountID: number }>(
          this.db,
          `SELECT DISTINCT TransferAccountID FROM transaction_splits
            WHERE TransactionID IN (${placeholders(chunk)}) AND TransferAccountID`,
          ...chunk
        ).map((row) => Number(row.TransferAccountID))
      );
    }
    return validIds(targets);
  }

  /**
   * Whether the budget has split parents in accounts held in a currency other
   * than the budget's (optionally only `currencies`): rate changes re-convert
   * those parents, and now their lines with them (A20).
   */
  hasForeignSplitParents(budgetId: number, currencies?: string[]): boolean {
    const filter = currencies?.filter((code) => typeof code === 'string' && code) ?? [];
    const row = getRow<{ Found: number }>(
      this.db,
      `SELECT 1 AS Found
         FROM transactions t
         JOIN accounts a ON a.ID = t.AccountID
         JOIN budgets b ON b.ID = t.BudgetID
        WHERE t.BudgetID = ?
          AND a.Currency != b.DisplayCurrency
          ${filter.length ? `AND a.Currency IN (${placeholders(filter)})` : ''}
          AND EXISTS (SELECT 1 FROM transaction_splits s WHERE s.TransactionID = t.ID)
        LIMIT 1`,
      budgetId,
      ...filter
    );
    return Boolean(row);
  }

  /** Whether any account of these (or, without ids, of the budget) holds a split parent. */
  hasSplitParents(budgetId: number, transactionIds?: number[]): boolean {
    return this.budgetRowMatches(
      budgetId,
      transactionIds,
      'EXISTS (SELECT 1 FROM transaction_splits s WHERE s.TransactionID = t.ID)'
    );
  }

  /**
   * Whether any of these rows (or, without ids, of the budget) has an empty
   * stored payee: rule runs now keep '' on rows whose payee they don't change,
   * where older builds wrote NULL.
   */
  hasEmptyPayees(budgetId: number, transactionIds?: number[]): boolean {
    return this.budgetRowMatches(budgetId, transactionIds, "t.Payee = ''");
  }

  /**
   * An amount (or transfer-leg rate) edit of this row now unlocks a reconciled
   * row whose bank amount changes, including the transfer partner and split
   * mirrors the edit moves, and a cross-currency transfer leg edit keeps the
   * partner's amount instead of re-deriving it at the market rate. v1.21 and
   * older keep the flags and re-derive the partner.
   */
  amountEditDiffersFromLegacy(transactionId: number): boolean {
    const row = this.queries.getTransactionByID(Number(transactionId));
    if (!row) return false;
    if (row.Reconciled) return true;
    if (row.TransferID) {
      const legs = this.queries.getTransactionsByTransferID(row.TransferID);
      if (legs.length === 2) {
        if (legs.some((leg) => leg.Reconciled)) return true;
        const currencies = new Set(
          legs.map((leg) => this.queries.getAccountAndBudget(leg.AccountID).account?.Currency)
        );
        if (currencies.size > 1) return true;
      }
    }
    return this.queries
      .getSplitMirrorTransactions(Number(transactionId))
      .some((mirror) => mirror.Reconciled);
  }

  /**
   * Whether any of these rows is the sent (outflow) leg of a two-leg transfer
   * between accounts in different currencies: an amount edit of it now
   * scales the received leg in proportion (see preparePartnerSync); v1.21.5
   * and older keep the received amount. Checked on the stored row, before
   * the edit.
   */
  scalesTransferPartners(transactionIds: readonly number[]): boolean {
    const ids = validIds(transactionIds);
    for (let index = 0; index < ids.length; index += CHUNK) {
      const chunk = ids.slice(index, index + CHUNK);
      const found = getRow<{ Found: number }>(
        this.db,
        `SELECT 1 AS Found
           FROM transactions t
           JOIN accounts a ON a.ID = t.AccountID
           JOIN transactions p ON p.TransferID = t.TransferID AND p.ID != t.ID
           JOIN accounts pa ON pa.ID = p.AccountID
          WHERE t.ID IN (${placeholders(chunk)})
            AND COALESCE(t.TransferID, '') != ''
            AND t.TransferID NOT GLOB 'split_transfer_*'
            AND COALESCE(t.OutflowNative, t.OutflowConverted, 0) > 0
            AND a.Currency != pa.Currency
            AND (SELECT COUNT(*) FROM transactions x WHERE x.TransferID = t.TransferID) = 2
          LIMIT 1`,
        ...chunk
      );
      if (found) return true;
    }
    return false;
  }

  /** A rate edit of this transfer now unlocks a reconciled leg whose amount changes. */
  transferHasReconciledLeg(transferId: string): boolean {
    return this.queries
      .getTransactionsByTransferID(String(transferId))
      .some((leg) => Boolean(leg.Reconciled));
  }

  // ---- Format 9: both legs of a transfer are worth the same in the budget
  // currency (transactions/transfer-balance.ts). Builds before it value each
  // leg at its own rate, so a write that values a leg of a transfer with a
  // foreign-currency leg ends differently there.

  /** Any of these rows is a leg of a two-leg transfer that has a foreign-currency leg. */
  transferValueFollows(transactionIds: readonly unknown[]): boolean {
    const ids = validIds(transactionIds);
    for (let index = 0; index < ids.length; index += CHUNK) {
      const chunk = ids.slice(index, index + CHUNK);
      const found = getRow<{ Found: number }>(
        this.db,
        `SELECT 1 AS Found
           FROM transactions t
           JOIN transactions x ON x.TransferID = t.TransferID
           JOIN accounts xa ON xa.ID = x.AccountID
           JOIN budgets b ON b.ID = x.BudgetID
          WHERE t.ID IN (${placeholders(chunk)})
            AND COALESCE(t.TransferID, '') != ''
            AND t.TransferID NOT GLOB 'split_transfer_*'
            AND xa.Currency != b.DisplayCurrency
          LIMIT 1`,
        ...chunk
      );
      if (found) return true;
    }
    return false;
  }

  /** The transfer with this key has a foreign-currency leg (a new leg joins it). */
  transferKeyValueFollows(transferId: unknown): boolean {
    if (typeof transferId !== 'string' || !transferId) return false;
    if (transferId.startsWith('split_transfer_')) return false;
    return Boolean(
      getRow<{ Found: number }>(
        this.db,
        `SELECT 1 AS Found
           FROM transactions x
           JOIN accounts xa ON xa.ID = x.AccountID
           JOIN budgets b ON b.ID = x.BudgetID
          WHERE x.TransferID = ? AND xa.Currency != b.DisplayCurrency
          LIMIT 1`,
        transferId
      )
    );
  }

  /** Any of these accounts is in another currency than its budget. */
  hasForeignAccount(accountIds: readonly unknown[]): boolean {
    const ids = validIds(accountIds);
    if (ids.length === 0) return false;
    return Boolean(
      getRow<{ Found: number }>(
        this.db,
        `SELECT 1 AS Found
           FROM accounts a JOIN budgets b ON b.ID = a.BudgetID
          WHERE a.ID IN (${placeholders(ids)}) AND a.Currency != b.DisplayCurrency
          LIMIT 1`,
        ...ids
      )
    );
  }

  /** The budget has a two-leg transfer (a pending or stored one) next to a foreign-currency account. */
  budgetHasForeignTransfers(budgetId: number): boolean {
    return Boolean(
      getRow<{ Found: number }>(
        this.db,
        `SELECT 1 AS Found
           FROM transactions t
           JOIN accounts a ON a.ID = t.AccountID
           JOIN budgets b ON b.ID = t.BudgetID
          WHERE t.BudgetID = ?
            AND COALESCE(t.TransferID, '') != ''
            AND t.TransferID NOT GLOB 'split_transfer_*'
            AND a.Currency != b.DisplayCurrency
          LIMIT 1`,
        Number(budgetId)
      )
    );
  }

  /** The account holds a leg of a two-leg transfer. */
  accountHasTransfers(accountId: number): boolean {
    return Boolean(
      getRow<{ Found: number }>(
        this.db,
        `SELECT 1 AS Found FROM transactions
          WHERE AccountID = ? AND COALESCE(TransferID, '') != ''
            AND TransferID NOT GLOB 'split_transfer_*'
          LIMIT 1`,
        Number(accountId)
      )
    );
  }

  /** Liability start edits now unlock a reconciled start row whose amount changes. */
  accountHasReconciledRows(accountId: number): boolean {
    return Boolean(
      getRow<{ Found: number }>(
        this.db,
        `SELECT 1 AS Found FROM transactions WHERE AccountID = ? AND Reconciled = TRUE LIMIT 1`,
        Number(accountId)
      )
    );
  }

  /** Custom rate changes now skip transfers with a reconciled leg. */
  budgetHasReconciledTransfers(budgetId: number): boolean {
    return this.budgetRowMatches(budgetId, undefined, "t.Reconciled = TRUE AND t.TransferID != ''");
  }

  /**
   * Amount actions on these rows (or, without ids, the budget's) now unlock
   * reconciled rows and keep a cross-currency transfer partner's amount (see
   * amountEditDiffersFromLegacy); checked loosely: any reconciled row or transfer leg.
   */
  hasReconciledOrTransferRows(budgetId: number, transactionIds?: number[]): boolean {
    return this.budgetRowMatches(
      budgetId,
      transactionIds,
      "(t.Reconciled = TRUE OR COALESCE(t.TransferID, '') != '')"
    );
  }

  /** Whether a row of the budget (limited to `transactionIds` when given) matches `condition`. */
  private budgetRowMatches(
    budgetId: number,
    transactionIds: number[] | undefined,
    condition: string
  ): boolean {
    const query = (ids: number[]) =>
      Boolean(
        getRow<{ Found: number }>(
          this.db,
          `SELECT 1 AS Found FROM transactions t
            WHERE t.BudgetID = ?
              ${ids.length ? `AND t.ID IN (${placeholders(ids)})` : ''}
              AND ${condition}
            LIMIT 1`,
          budgetId,
          ...ids
        )
      );
    if (!transactionIds) return query([]);
    const ids = validIds(transactionIds);
    for (let index = 0; index < ids.length; index += CHUNK) {
      if (query(ids.slice(index, index + CHUNK))) return true;
    }
    return false;
  }

  /**
   * Account currency changes now re-sync the account's split lines with the
   * re-converted parents.
   */
  accountHasSplitParents(accountId: number): boolean {
    const row = getRow<{ Found: number }>(
      this.db,
      `SELECT 1 AS Found FROM transactions t
        WHERE t.AccountID = ?
          AND EXISTS (SELECT 1 FROM transaction_splits s WHERE s.TransactionID = t.ID)
        LIMIT 1`,
      accountId
    );
    return Boolean(row);
  }

  /**
   * Deleting a category (or every category of a group) that still holds
   * transactions now also deletes their transfer partners and split mirrors
   * and recalculates the accounts (A5); older builds let the rows cascade and
   * leave the balances as they were.
   */
  categoriesHoldTransactions(categoryIds: number[]): boolean {
    const ids = validIds(categoryIds);
    if (!ids.length) return false;
    const row = getRow<{ Found: number }>(
      this.db,
      `SELECT 1 AS Found FROM transactions WHERE CategoryID IN (${placeholders(ids)}) LIMIT 1`,
      ...ids
    );
    return Boolean(row);
  }

  /** categoriesHoldTransactions for every category in a group. */
  categoryGroupHoldsTransactions(groupId: number): boolean {
    const row = getRow<{ Found: number }>(
      this.db,
      `SELECT 1 AS Found FROM transactions t
         JOIN categories c ON c.ID = t.CategoryID
        WHERE c.CategoryGroupID = ?
        LIMIT 1`,
      groupId
    );
    return Boolean(row);
  }

  /**
   * Deleting a loan / mortgage / credit card account deletes the categories it
   * owns. Rows OTHER accounts hold in them (the checking side of loan
   * payments) now move to Uncategorized (A7); older builds cascade-delete them.
   */
  accountDeleteMovesOtherRows(accountId: number): boolean {
    const account = getRow<{ BudgetID: number; Name: string; Metadata: string | null }>(
      this.db,
      'SELECT BudgetID, Name, Metadata FROM accounts WHERE ID = ?',
      accountId
    );
    if (!account) return false;
    let metadata: Record<string, unknown> = {};
    try {
      metadata = JSON.parse(account.Metadata || '{}') as Record<string, unknown>;
    } catch {
      metadata = {};
    }
    const owned = [metadata.linked_category_id, metadata.cc_payment_category_id].filter(
      (value): value is number => typeof value === 'number'
    );
    // deleteAccount's by-name fallback for accounts without metadata links
    const byName = allRows<{ ID: number }>(
      this.db,
      `SELECT c.ID FROM categories c
         JOIN category_groups g ON g.ID = c.CategoryGroupID
        WHERE c.BudgetID = ? AND c.Name = ? AND g.Name IN ('Liabilities', 'Credit Card Payments')`,
      account.BudgetID,
      account.Name
    ).map((row) => row.ID);
    const categories = validIds([...owned, ...byName]);
    if (!categories.length) return false;
    const list = placeholders(categories);
    const row = getRow<{ Found: number }>(
      this.db,
      `SELECT 1 AS Found WHERE
         EXISTS (SELECT 1 FROM transactions
                  WHERE CategoryID IN (${list}) AND AccountID != ?)
         OR EXISTS (SELECT 1 FROM transaction_splits s
                      JOIN transactions t ON t.ID = s.TransactionID
                     WHERE s.CategoryID IN (${list}) AND t.AccountID != ?)`,
      ...categories,
      accountId,
      ...categories,
      accountId
    );
    return Boolean(row);
  }
}
