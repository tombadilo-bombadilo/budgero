import { ImportDuplicateService, type ImportIdentity } from '../import/duplicate-planner.js';
import { DatabaseAdapter } from '../../database/interface.js';
import { allRows, atomically, getRow, run } from '../../database/sql.js';
import { TransactionWriteBatch, type PendingTransactionRow } from './write-batch.js';
import { SplitService, isPinnedMirror, scaleMagnitude, type SplitInput } from './split-service.js';
import {
  captureRestoreSnapshot,
  restoreTransactionSnapshot,
  type TransactionRestoreSnapshot,
} from './restore.js';
import {
  Transaction,
  GetTransactionsByAccountRow,
  AccountTransactionPage,
  AccountTransactionPageOptions,
  AccountTransactionSummary,
  AccountFutureBalanceAdjustment,
  AccountUncategorizedCount,
  AccountBalanceHistoryTransaction,
  SimilarTransaction,
  SimilarTransactionQuery,
  TransferLinkCandidate,
  TransferLinkCandidateQuery,
  GetTransactionsByAccountAndMonthRow,
  GetAllTransactions,
  GetTransactionsByCategoryAndMonthRow,
  TransactionAmountsSnapshot,
  TransactionLinks,
  UndatedTransaction,
} from './types.js';
import { NotFoundError, ValidationError } from '../../types';
import { TransactionQueries } from './queries.js';
import { CurrencyService } from '../currency/index.js';
import { CategoryService } from '../categories/index.js';
import { isDebtAccountType } from '../accounts/types.js';
import {
  ensureCategoryGroup,
  ensureTransferCategory,
  ensureUncategorizedCategory,
} from './category-helpers.js';

import { createLogger } from '../../logger.js';
import { asMilli, ZERO_MILLI, type MilliUnits } from '../../money/index.js';
import {
  assertValidExchangeRate,
  convertScaled,
  isCryptoCurrency,
} from '../../currencies/index.js';
import {
  assertTransactionDate,
  getLocalDateString,
  isCalendarDate,
  parseDateOnlyLocal,
} from '../../utils/date.js';
import type { BalanceHistoryBucket, BalanceHistoryRow } from './types.js';
import {
  applyTransferAmounts as applyDirectTransferAmounts,
  applyTransferRate as applyDirectTransferRate,
  getTransferRateDetails as loadTransferRateDetails,
  type TransferRateDetails,
} from './transfer-rate.js';
import { balanceTransferPairs } from './transfer-balance.js';
import { isAccountOnBudget } from './transfer-payee.js';
import { clock } from '../../utils/clock.js';
import { normalizeTimeOfDay, parseTimeOfDay } from '../../utils/time-of-day.js';

export type {
  Transaction,
  GetTransactionsByAccountRow,
  GetTransactionsByAccountAndMonthRow,
  GetAllTransactions,
  GetTransactionsByCategoryAndMonthRow,
  TransactionSplit,
  TransactionSplitWithMirror,
  SplitMirrorAmounts,
  PayeeListItem,
  LabelListItem,
} from './types.js';
export type { TransferRateDetails } from './transfer-rate.js';
export type { TransactionRestoreSnapshot } from './restore.js';
export {
  TransactionWriteBatch,
  type BatchRowRef,
  type PendingTransactionRow,
} from './write-batch.js';
export {
  isAccountOnBudget,
  resolveTransferPayees,
  transferInvolvesOffBudgetAccount,
} from './transfer-payee.js';
export { normalizePayeeName, type NormalizePayeeOptions } from './payee-name.js';
const debugLog = createLogger('services:transactions');

/** What the split editor saves (TransactionService.saveSplitTransaction). */
export interface SplitSaveInput {
  amount?: { inflow: MilliUnits; outflow: MilliUnits; currency: 'native' | 'converted' };
  exactAmount?: SplitParentAmounts;
  splits: SplitInput[];
}

/** The fields split handling reads from a parent row. */
const splitParentOf = (row: Transaction): PendingTransactionRow => ({
  AccountID: row.AccountID,
  BudgetID: row.BudgetID,
  Date: row.Date,
  Memo: row.Memo ?? '',
  Payee: row.Payee ?? null,
  LabelID: row.LabelID ?? null,
  TransferID: row.TransferID || null,
  InflowConverted: row.InflowConverted,
  OutflowConverted: row.OutflowConverted,
  InflowNative: row.InflowNative ?? row.InflowConverted,
  OutflowNative: row.OutflowNative ?? row.OutflowConverted,
});

/** A split parent's stored amounts and rate, put back verbatim by an undo. */
export interface SplitParentAmounts {
  InflowNative: MilliUnits | null;
  OutflowNative: MilliUnits | null;
  InflowConverted: MilliUnits;
  OutflowConverted: MilliUnits;
  ExchangeRate?: number | null;
  ExchangeRateOverride?: boolean | number;
}

/** One row of a batch edit; omitted fields stay as they are. */
export interface TransactionBatchEdit {
  id: number;
  accountId?: number;
  categoryId?: number;
  payee?: string | null;
  /** null clears the label. */
  labelId?: number | null;
}

export interface ReconcileResult {
  reconciledIds: number[];
  /** Rows the reconcile also had to mark cleared (legacy lock-everything mode). */
  newlyClearedIds: number[];
  previousReconciledAt: string | null;
}

/**
 * TransactionService - Port of Go transactions service
 * Handles complex transaction management with running balance calculations
 */
/** Converted amounts for a new row, resolved before the insert (see resolveConversion). */
export interface TransactionConversion {
  inflowConverted: MilliUnits;
  outflowConverted: MilliUnits;
  resolvedExchangeRate: number | null;
  usesPinnedExchangeRate: boolean;
  markPending: boolean;
}

/** addTransaction's arguments, for insertTransaction. */
export interface NewTransactionRow {
  inflowOriginal: MilliUnits;
  outflowOriginal: MilliUnits;
  accountId: number;
  categoryId: number;
  budgetId: number;
  date: string;
  memo: string;
  transferId?: string;
  payee?: string;
  labelId?: number | null;
  excludeFromReadyToAssign?: boolean;
  importIdentities?: ImportIdentity[];
  cleared?: boolean;
  explicitId?: number;
  /** Optional time of day ('HH:MM', local, no time zone). */
  time?: string | null;
}

export class TransactionService {
  private queries: TransactionQueries;

  private currencyService: CurrencyService;

  private categoryService: CategoryService;

  private splits: SplitService;

  constructor(private db: DatabaseAdapter) {
    this.queries = new TransactionQueries(db);
    this.currencyService = new CurrencyService(db);
    this.categoryService = new CategoryService(db);
    this.splits = new SplitService(db);
  }

  private resolvePayee(
    incoming: string | undefined,
    existing: string | null | undefined
  ): string | null {
    if (incoming === undefined) return existing ?? null;
    return incoming.trim() || null;
  }

  private normalizeLabelId(value: number | null | undefined): number | null {
    if (value === null || value === undefined) {
      return null;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return null;
    }
    return Math.floor(parsed);
  }

  private assertLabelBelongsToBudget(labelId: number, budgetId: number): void {
    const label = this.queries.getLabelById(labelId, budgetId);
    if (!label) {
      throw new NotFoundError(`Label '${labelId}' does not exist in budget '${budgetId}'`);
    }
  }

  /**
   * AddTransaction - Creates a new transaction with proper running balance management
   * Now supports multi-currency with automatic conversion
   */
  async addTransaction(
    inflowOriginal: MilliUnits,
    outflowOriginal: MilliUnits,
    accountId: number,
    categoryId: number,
    budgetId: number,
    date: string,
    memo: string,
    transferId = '',
    payee?: string,
    labelId?: number | null,
    exchangeRateOverride?: number | null,
    excludeFromReadyToAssign = false,
    importIdentities: ImportIdentity[] = [],
    cleared = false,
    // Undo/redo re-inserts a row under its original ID so older history entries stay valid.
    explicitId?: number,
    // With a batch the row is only queued (the result is its batch step index);
    // batch.commit() writes it together with the batch's other steps.
    batch?: TransactionWriteBatch,
    // Optional time of day ('HH:MM', local wall-clock, no time zone).
    time?: string | null
  ): Promise<number> {
    assertTransactionDate(date);
    const normalizedTime = normalizeTimeOfDay(time);
    debugLog('🔵 TransactionService.addTransaction called with:', {
      inflowOriginal,
      outflowOriginal,
      accountId,
      categoryId,
      budgetId,
      date,
      memo,
      transferId,
      payee,
      labelId,
      exchangeRateOverride,
    });

    const { account, budget } = this.queries.getAccountAndBudget(accountId, budgetId);
    const conversion = await this.resolveConversion(
      account?.Currency,
      budget,
      date,
      budgetId,
      inflowOriginal,
      outflowOriginal,
      exchangeRateOverride
    );
    const input: NewTransactionRow = {
      inflowOriginal,
      outflowOriginal,
      accountId,
      categoryId,
      budgetId,
      date,
      memo,
      transferId,
      payee,
      labelId,
      excludeFromReadyToAssign,
      importIdentities,
      cleared,
      explicitId,
      time: normalizedTime,
    };
    if (batch) {
      return batch.queue(() => this.insertTransaction(input, conversion), {
        AccountID: accountId,
        BudgetID: budgetId,
        Date: date,
        Time: normalizedTime,
        Memo: memo,
        Payee: payee?.trim() || null,
        LabelID: this.normalizeLabelId(labelId),
        TransferID: transferId || null,
        InflowConverted: conversion.inflowConverted,
        OutflowConverted: conversion.outflowConverted,
        InflowNative: inflowOriginal,
        OutflowNative: outflowOriginal,
      });
    }
    return this.insertTransaction(input, conversion);
  }

  /**
   * The async half of addTransaction: resolves the exchange rate for a row in
   * `accountCurrency` and the converted amounts. Writes no budget data, so
   * callers that must insert atomically (account creation) run it before
   * opening their transaction. Throws when a crypto row has no rate.
   */
  async resolveConversion(
    accountCurrency: string | undefined,
    budget: { DisplayCurrency: string } | null | undefined,
    date: string,
    budgetId: number,
    inflowOriginal: MilliUnits,
    outflowOriginal: MilliUnits,
    exchangeRateOverride?: number | null
  ): Promise<TransactionConversion> {
    const account = accountCurrency === undefined ? undefined : { Currency: accountCurrency };
    // Calculate converted amounts (will be same as original if currencies match)
    let inflowConverted: MilliUnits = inflowOriginal;
    let outflowConverted: MilliUnits = outflowOriginal;
    let resolvedExchangeRate: number | null = null;
    const pinnedExchangeRate =
      typeof exchangeRateOverride === 'number' &&
      Number.isFinite(exchangeRateOverride) &&
      exchangeRateOverride > 0
        ? exchangeRateOverride
        : null;
    const usesPinnedExchangeRate =
      pinnedExchangeRate !== null &&
      Boolean(account && budget && account.Currency !== budget.DisplayCurrency);

    if (account && budget && account.Currency !== budget.DisplayCurrency) {
      // Use full resolution chain: custom date-range → official → manual → fallback → 1:1
      let rate =
        pinnedExchangeRate ??
        (await this.currencyService.resolveRate(
          account.Currency,
          budget.DisplayCurrency,
          date,
          budgetId
        ));

      if (!rate) {
        // Crypto never falls back to 1:1 — a BTC transaction converted at
        // parity would corrupt the budget by orders of magnitude.
        if (isCryptoCurrency(account.Currency) || isCryptoCurrency(budget.DisplayCurrency)) {
          throw new ValidationError(
            `No exchange rate available for ${account.Currency} → ${budget.DisplayCurrency}. ` +
              `Add a manual rate or reconnect before recording this transaction.`
          );
        }
        // Fiat: 1:1 placeholder, marked ConversionPending and resynced later.
        rate = 1;
      }

      resolvedExchangeRate = rate;
      inflowConverted = asMilli(
        convertScaled(inflowOriginal, rate || 1, account.Currency, budget.DisplayCurrency)
      );
      outflowConverted = asMilli(
        convertScaled(outflowOriginal, rate || 1, account.Currency, budget.DisplayCurrency)
      );
    }

    // Capture whether we need to mark this row pending (manual/adjacent/1:1)
    let markPending = false;
    if (
      account &&
      budget &&
      account.Currency !== budget.DisplayCurrency &&
      !usesPinnedExchangeRate
    ) {
      const official = await this.currencyService.getLocalRate(
        account.Currency,
        budget.DisplayCurrency,
        date,
        budgetId
      );
      const custom = await this.currencyService.getCustomRate(
        account.Currency,
        budget.DisplayCurrency,
        date,
        budgetId
      );
      const manual = await this.currencyService.getManualRate(
        account.Currency,
        budget.DisplayCurrency,
        budgetId
      );
      markPending = (!official && !custom) || !!manual;
    }

    return {
      inflowConverted,
      outflowConverted,
      resolvedExchangeRate,
      usesPinnedExchangeRate,
      markPending,
    };
  }

  /**
   * The synchronous half of addTransaction: inserts the row with an already
   * resolved conversion. Joins the caller's transaction when there is one.
   */
  insertTransaction(input: NewTransactionRow, conversion: TransactionConversion): number {
    const {
      inflowOriginal,
      outflowOriginal,
      accountId,
      budgetId,
      date,
      memo,
      transferId = '',
      payee,
      labelId,
      excludeFromReadyToAssign = false,
      importIdentities = [],
      cleared = false,
      explicitId,
      time = null,
    } = input;
    let { categoryId } = input;
    const { account } = this.queries.getAccountAndBudget(accountId, budgetId);
    const {
      inflowConverted,
      outflowConverted,
      resolvedExchangeRate,
      usesPinnedExchangeRate,
      markPending,
    } = conversion;

    const normalizedPayeeValue = (() => {
      const trimmed = payee?.trim();
      return trimmed || null;
    })();

    const normalizedLabelId = this.normalizeLabelId(labelId);
    if (normalizedLabelId !== null) {
      this.assertLabelBelongsToBudget(normalizedLabelId, budgetId);
    }

    const insert = (): number => {
      const imports = new ImportDuplicateService(this.db);
      const existing =
        importIdentities[0] && imports.findOperation(importIdentities[0].operationId);
      if (existing !== undefined) return existing;
      // Variables for overpayment split handling (need to be in outer scope)
      let needsOverpaymentSplit = false;
      let spendingAmount: MilliUnits = ZERO_MILLI;
      let overpaymentAmount: MilliUnits = ZERO_MILLI;
      let linkedCategoryIdForSplit: number | undefined;
      let transfersCategoryIdForSplit: number | undefined;

      // 1. If transferID is provided, determine the appropriate category
      // Debt account transfers: source side gets linked category (spending), dest side gets Transfers
      // NOTE: Credit cards are NOT included - CC spending is categorized when you use the card,
      // payments to CC are just neutral transfers covering already-categorized expenses.
      if (transferId) {
        const isCurrentDebt = isDebtAccountType(account?.Type);
        const isCurrentOnBudget = account?.OnBudget !== false && Number(account?.OnBudget) !== 0;
        const isCurrentOutflow = outflowOriginal > 0;
        const isCurrentInflow = inflowOriginal > 0;

        debugLog('🔍 Checking transfer categorization:', {
          transferId,
          accountId,
          accountType: account?.Type,
          isCurrentDebt,
          isCurrentOnBudget,
          isCurrentOutflow,
          isCurrentInflow,
        });

        const partner = getRow<{
          AccountID: number;
          TxInflow: number;
          TxOutflow: number;
          Type: string;
          OnBudget: boolean | number;
          BalanceNative: number;
          Metadata: string;
        }>(
          this.db,
          `SELECT t.AccountID, t.InflowConverted as TxInflow, t.OutflowConverted as TxOutflow,
                  a.Type, a.OnBudget, a.BalanceNative, a.Metadata
           FROM transactions t
           JOIN accounts a ON t.AccountID = a.ID
           WHERE t.TransferID = ? AND t.TransferID != '' AND t.AccountID != ?
           LIMIT 1`,
          transferId,
          accountId
        );

        const isPartnerDebt = partner && isDebtAccountType(partner.Type);
        const isPartnerOnBudget = partner && partner.OnBudget !== false && partner.OnBudget !== 0;

        // Calculate pre-transfer balance (before partner's transaction was applied)
        const partnerPreTransferBalance = partner
          ? partner.BalanceNative - (partner.TxInflow || 0) + (partner.TxOutflow || 0)
          : 0;

        debugLog('🔍 Partner account info:', {
          partnerId: partner?.AccountID,
          partnerType: partner?.Type,
          isPartnerDebt,
          isPartnerOnBudget,
          partnerBalance: partner?.BalanceNative,
          partnerPreTransferBalance,
        });

        // Determine if this is a debt payment scenario:
        // Transfer FROM on-budget non-debt TO on-budget debt
        // All debt types (credit, loan, mortgage) are handled uniformly
        let useDebtCategory = false;
        let linkedCategoryId: number | undefined;
        let debtAccountBalance = 0;

        if (
          isCurrentOutflow &&
          !isCurrentDebt &&
          isCurrentOnBudget &&
          isPartnerDebt &&
          isPartnerOnBudget
        ) {
          // Current is SOURCE (outflow, non-debt) → Partner is DEST (debt)
          // Source side gets linked category from destination's metadata
          useDebtCategory = true;
          // Use PRE-TRANSFER balance to calculate debt owed
          debtAccountBalance = partnerPreTransferBalance;
          try {
            const metadata = JSON.parse(partner?.Metadata || '{}');
            linkedCategoryId = metadata.linked_category_id;
          } catch {
            // Metadata parsing failed
          }

          // Lazy creation: if no linked category exists, create one for the debt account
          if (!linkedCategoryId && partner) {
            linkedCategoryId = this.ensureDebtAccountCategory(partner.AccountID, budgetId);
            debugLog('🆕 Created linked category for debt account:', linkedCategoryId);
          }

          // Calculate spending cap: only count spending up to the debt balance
          // If debt balance is -600 and transfer is 700, only 600 counts as spending
          const transferAmount = outflowOriginal;
          // debtAccountBalance is negative for debt, so abs() gives positive debt amount
          // If balance is positive (overpaid), debt owed is 0
          const debtOwed = debtAccountBalance < 0 ? Math.abs(debtAccountBalance) : 0;
          spendingAmount = asMilli(Math.min(transferAmount, debtOwed));
          overpaymentAmount = asMilli(transferAmount - spendingAmount);

          debugLog(
            `💳 Debt payment calc: balance=${debtAccountBalance}, debtOwed=${debtOwed}, transfer=${transferAmount}, spending=${spendingAmount}, overpay=${overpaymentAmount}`
          );

          if (spendingAmount > 0 && overpaymentAmount > 0) {
            // Overpaying with some debt - need to split transaction after creation
            needsOverpaymentSplit = true;
            linkedCategoryIdForSplit = linkedCategoryId;
            transfersCategoryIdForSplit = ensureTransferCategory(this.categoryService, budgetId);
            debugLog(
              `💰 Overpayment detected: ${transferAmount} transfer, ${spendingAmount} spending (capped at debt), ${overpaymentAmount} excess`
            );
          } else if (spendingAmount === 0) {
            // No debt to pay off (balance is positive) - use Transfers category instead
            useDebtCategory = false;
            debugLog('💳 No debt to pay off (balance >= 0) - using Transfers category');
          }

          debugLog('💳 SOURCE side of debt payment - will use linked category:', linkedCategoryId);
        } else if (
          isCurrentInflow &&
          isCurrentDebt &&
          isCurrentOnBudget &&
          !isPartnerDebt &&
          isPartnerOnBudget
        ) {
          // Current is DEST (inflow, debt) → Partner is SOURCE (non-debt)
          // Destination side gets "Transfers" category
          // Partner (source) should get linked category - update it
          useDebtCategory = false; // This side uses Transfers
          try {
            const metadata = JSON.parse((account?.Metadata as string) || '{}');
            linkedCategoryId = metadata.linked_category_id;
          } catch {
            // Metadata parsing failed
          }

          // Lazy creation: if no linked category exists, create one for this debt account
          if (!linkedCategoryId) {
            linkedCategoryId = this.ensureDebtAccountCategory(accountId, budgetId);
            debugLog('🆕 Created linked category for this debt account:', linkedCategoryId);
          }

          debugLog(
            '💳 DEST side of debt payment - will use Transfers, partner uses linked category:',
            linkedCategoryId
          );

          // Update partner (source) transaction to use linked category if it exists
          if (linkedCategoryId && partner) {
            run(
              this.db,
              `UPDATE transactions
               SET CategoryID = ?
               WHERE TransferID = ? AND TransferID != '' AND AccountID = ?`,
              linkedCategoryId,
              transferId,
              partner.AccountID
            );
            debugLog('📝 Updated source transaction to use linked category');
          }
        }

        const transfersCategoryId = ensureTransferCategory(this.categoryService, budgetId);

        // Determine if user specified a custom category (not the default Transfers category)
        // The user can specify a category for on-budget → off-budget transfers to treat them as spending
        // We detect this by checking if:
        // 1. A valid category was passed (categoryId !== 0)
        // 2. The category is NOT the Transfers category
        // 3. The current account is the on-budget leg of a transfer crossing
        //    the budget boundary. For a source leg the partner may not exist
        //    yet, so the frontend supplies the correct category; an incoming
        //    destination leg can verify that its existing partner is off-budget.
        debugLog('🔍 Category decision debug:', {
          categoryId,
          transfersCategoryId,
          isCurrentOutflow,
          isCurrentOnBudget,
          useDebtCategory,
          linkedCategoryId,
          'categoryId !== 0': categoryId !== 0,
          'categoryId !== transfersCategoryId': categoryId !== transfersCategoryId,
        });

        const userSpecifiedCustomCategory =
          isCurrentOnBudget &&
          !useDebtCategory &&
          categoryId !== 0 &&
          categoryId !== transfersCategoryId &&
          (isCurrentOutflow || (isCurrentInflow && partner && !isPartnerOnBudget));

        if (userSpecifiedCustomCategory) {
          // Keep the user's selected category for off-budget transfers
          debugLog('✅ Keeping user-specified category for off-budget transfer:', categoryId);
        } else if (useDebtCategory && linkedCategoryId) {
          categoryId = linkedCategoryId;
          debugLog('✅ Using linked debt category for source side:', categoryId);
        } else {
          categoryId = transfersCategoryId;
          debugLog('📁 Using regular "Transfers" category');
        }
      }

      // No category specified (id 0) — fall back to "Uncategorized", creating it lazily.
      // Budgets created before it became a default don't have it, and the frontend resolves
      // category names to 0 when no match is found (e.g. split parents).
      if (!categoryId) {
        categoryId = ensureUncategorizedCategory(this.categoryService, budgetId);
      }

      // 2. Validate the category exists
      try {
        this.categoryService.getCategory(categoryId);
      } catch {
        throw new NotFoundError(`Category '${categoryId}' does not exist`);
      }

      // 3. Get previous running balances (both original and converted).
      // Plain transactions normally append at the newest ledger position. In that
      // common case the latest row supplies both balances and there are no future
      // rows to update. Keep the established transfer path unchanged.
      let plainAppendOnly = false;
      let prevBalanceConverted: number;
      let prevBalanceOriginal: number;
      if (!transferId) {
        const latest = this.queries.getLatestRunningBalances(accountId);
        plainAppendOnly = explicitId === undefined && (latest === null || latest.Date <= date);
        const previous = plainAppendOnly
          ? latest
          : this.queries.getRunningBalancesBefore(accountId, date, explicitId);
        prevBalanceConverted = previous?.RunningBalanceConverted ?? 0;
        prevBalanceOriginal = previous?.RunningBalanceNative ?? 0;
      } else {
        prevBalanceConverted =
          this.queries.getRunningBalanceBefore(accountId, date, explicitId) || 0;
        prevBalanceOriginal =
          this.queries.getRunningBalanceOriginalBefore(accountId, date, explicitId) || 0;
      }

      // 4. Compute new balances
      const deltaConverted = inflowConverted - outflowConverted;
      const deltaOriginal = inflowOriginal - outflowOriginal;
      const newBalanceConverted = prevBalanceConverted + deltaConverted;
      const newBalanceOriginal = prevBalanceOriginal + deltaOriginal;

      // Ensure payee is saved for directory/combobox use
      if (normalizedPayeeValue) {
        this.queries.insertPayee(budgetId, normalizedPayeeValue);
      }

      // 5. Insert the transaction with all amounts and balances
      const id = this.queries.insertTransactionWithBalance(
        inflowConverted,
        outflowConverted,
        inflowOriginal,
        outflowOriginal,
        categoryId,
        accountId,
        date,
        memo,
        normalizedPayeeValue,
        budgetId,
        newBalanceConverted,
        newBalanceOriginal,
        transferId || null,
        resolvedExchangeRate,
        normalizedLabelId,
        usesPinnedExchangeRate,
        excludeFromReadyToAssign,
        cleared,
        explicitId,
        normalizeTimeOfDay(time)
      );

      // If rate was manual/adjacent/1:1, mark pending for later recalc
      if (markPending) this.queries.setConversionPending(id, true);

      // 6. Bump future balances (both converted and original). A newest plain
      // transaction has no future rows; backdated plain adds update both balance
      // columns in one scan. Transfers retain their established behavior.
      if (!transferId) {
        if (!plainAppendOnly) {
          this.queries.bumpFutureBalancesCombined(
            accountId,
            date,
            id,
            deltaConverted,
            deltaOriginal
          );
        }
      } else {
        this.queries.bumpFutureBalances(accountId, date, id, deltaConverted);
        this.queries.bumpFutureBalancesOriginal(accountId, date, id, deltaOriginal);
      }

      // 7. Update account-level balance (both original and converted)
      this.queries.updateAccountBalance(
        accountId,
        inflowOriginal,
        outflowOriginal,
        inflowConverted,
        outflowConverted
      );

      // 8. Handle overpayment splits for debt payments
      // If paying more than the debt balance, split into: spending (capped) + excess (Transfers)
      if (needsOverpaymentSplit && linkedCategoryIdForSplit && transfersCategoryIdForSplit) {
        debugLog(
          `📊 Creating overpayment splits: ${spendingAmount} to debt category, ${overpaymentAmount} to Transfers`
        );

        // Delete any existing splits (shouldn't be any, but be safe)
        this.queries.deleteSplitsForTransaction(id);

        // Split 1: Spending amount to linked debt category
        if (spendingAmount > 0) {
          this.queries.insertSplitLine({
            TransactionID: id,
            CategoryID: linkedCategoryIdForSplit,
            Memo: 'Debt payment',
            InflowConverted: ZERO_MILLI,
            OutflowConverted: spendingAmount,
            InflowNative: ZERO_MILLI,
            OutflowNative: spendingAmount,
            OrderIndex: 0,
          });
        }

        // Split 2: Overpayment amount to Transfers category
        this.queries.insertSplitLine({
          TransactionID: id,
          CategoryID: transfersCategoryIdForSplit,
          Memo: 'Overpayment',
          InflowConverted: ZERO_MILLI,
          OutflowConverted: overpaymentAmount,
          InflowNative: ZERO_MILLI,
          OutflowNative: overpaymentAmount,
          OrderIndex: 1,
        });

        debugLog('✅ Created overpayment splits');
      }

      for (const identity of importIdentities) imports.record(id, identity);

      // The second leg completes the pair: both are worth the same in the budget currency.
      if (transferId) balanceTransferPairs(this.db, { transferIds: [transferId] });
      debugLog('✅ Transaction added successfully with ID:', id);
      return id;
    };
    // Joins the caller's transaction when there is one.
    return atomically(this.db, () => {
      const id = insert();
      if (transferId) this.normalizeTransferPayees(transferId);
      return id;
    });
  }

  /** A batch whose queued writes commit together in one DB transaction. */
  createWriteBatch(): TransactionWriteBatch {
    return new TransactionWriteBatch(this.db);
  }

  /**
   * GetAllTransactions - Gets all transactions for a budget
   */
  getAllTransactions(budgetId: number, limit?: number): GetAllTransactions[] {
    return this.queries.getAllTransactions(budgetId, limit);
  }

  /**
   * GetAllTransactionsDetailed - Gets all transactions for a budget with full details
   * Returns same format as getTransactionsByAccount but includes Account field for all accounts.
   * Pass `afterDate` to return only rows dated after it.
   */
  getAllTransactionsDetailed(budgetId: number, afterDate?: string): GetTransactionsByAccountRow[] {
    return this.queries.getAllTransactionsDetailed(budgetId, afterDate);
  }

  /**
   * GetAllTransactionsAnalytics - Budget-wide rows with split parents expanded
   * into their split lines; for aggregation views, not registers
   */
  getAllTransactionsAnalytics(budgetId: number): GetTransactionsByAccountRow[] {
    return this.queries.getAllTransactionsAnalytics(budgetId);
  }

  /**
   * Transactions without a usable date (see the date guard). Each comes with
   * the date it had before it was cleared when this device's history still
   * holds that edit; history is per device, so the suggestion is only a hint
   * for the person choosing the date.
   */
  listUndatedTransactions(): UndatedTransaction[] {
    const rows = this.queries.listUndatedTransactions();
    if (rows.length === 0) return [];
    const previous = new Map<number, string>();
    for (const entry of this.queries.listDateEditHistory()) {
      try {
        const payload = JSON.parse(entry.Payload) as { id?: unknown; columnName?: unknown };
        const { id } = payload;
        if (typeof id !== 'number' || payload.columnName !== 'Date' || previous.has(id)) continue;
        const undo = JSON.parse(entry.UndoOps ?? '[]') as { args?: { newValue?: unknown } }[];
        const before = undo[0]?.args?.newValue;
        if (typeof before === 'string' && isCalendarDate(before)) {
          previous.set(id, before.slice(0, 10));
        }
      } catch {
        // An unreadable history entry only costs the suggestion.
      }
    }
    return rows.map((row) => ({ ...row, suggestedDate: previous.get(row.id) ?? null }));
  }

  /**
   * GetTransactionsByAccount - Gets transactions for a specific account
   */
  getTransactionsByAccount(accountId: number): GetTransactionsByAccountRow[] {
    return this.queries.getTransactionsByAccount(accountId);
  }

  getTransactionsByAccountPage(
    accountId: number,
    options: AccountTransactionPageOptions = {}
  ): AccountTransactionPage {
    return this.queries.getTransactionsByAccountPage(accountId, options);
  }

  findSimilarTransactions(query: SimilarTransactionQuery): SimilarTransaction[] {
    return this.queries.findSimilarTransactions(query);
  }

  findTransferLinkCandidates(query: TransferLinkCandidateQuery): TransferLinkCandidate[] {
    return this.queries.findTransferLinkCandidates(query);
  }

  getTransactionsByAccountRange(
    accountId: number,
    fromDate?: string,
    toDate?: string
  ): GetTransactionsByAccountRow[] {
    return this.queries.getTransactionsByAccountRange(accountId, fromDate, toDate);
  }

  getAccountTransactionSummary(
    accountId: number,
    fromDate?: string,
    toDate?: string
  ): AccountTransactionSummary {
    return this.queries.getAccountTransactionSummary(accountId, fromDate, toDate);
  }

  getFutureBalanceAdjustments(
    budgetId: number,
    afterDate: string
  ): AccountFutureBalanceAdjustment[] {
    return this.queries.getFutureBalanceAdjustments(budgetId, afterDate);
  }

  getUncategorizedCountsByAccount(budgetId: number): AccountUncategorizedCount[] {
    return this.queries.getUncategorizedCountsByAccount(budgetId);
  }

  getAccountBalanceHistory(
    accountId: number,
    fromDate: string,
    toDate: string
  ): AccountBalanceHistoryTransaction[] {
    return this.queries.getAccountBalanceHistory(accountId, fromDate, toDate);
  }

  getTransactionForAccountRegister(id: number): GetTransactionsByAccountRow {
    const transaction = this.queries.getTransactionForAccountRegister(id);
    if (!transaction) {
      throw new NotFoundError('Transaction', id);
    }
    return transaction;
  }

  /**
   * GetTransactionsByAccountAndMonth - Gets transactions for an account in a specific month
   */
  getTransactionsByAccountAndMonth(
    accountId: number,
    month: string
  ): GetTransactionsByAccountAndMonthRow[] {
    return this.queries.getTransactionsByAccountAndMonth(accountId, month);
  }

  /**
   * Transactions of several accounts in one month, in one query: the same rows and order as
   * getTransactionsByAccountAndMonth per account, concatenated in `accountIds` order.
   */
  getTransactionsByAccountsAndMonth(
    accountIds: readonly number[],
    month: string
  ): GetTransactionsByAccountAndMonthRow[] {
    return this.queries.getTransactionsByAccountsAndMonth(accountIds, month);
  }

  /**
   * GetTransactionsByCategory - Gets all transactions for a category
   */
  getTransactionsByCategory(categoryId: number): Transaction[] {
    return this.queries.getTransactionsByCategory(categoryId);
  }

  /**
   * GetTransactionByID - Gets a specific transaction by ID
   */
  getTransactionByID(id: number): Transaction {
    const transaction = this.queries.getTransactionByID(id);
    if (!transaction) {
      throw new NotFoundError('Transaction', id);
    }
    return transaction;
  }

  /** Update non-balance fields without entering the full balance-recalculation path. */
  updatePlainTransactionMetadata(
    id: number,
    categoryId: number,
    memo: string,
    payee?: string
  ): void {
    const transaction = this.getTransactionByID(id);
    if (transaction.TransferID) {
      throw new ValidationError('Plain transaction metadata updates cannot modify transfers');
    }

    const normalizedPayee = this.resolvePayee(payee, transaction.Payee);
    atomically(this.db, () => {
      this.queries.recategorizeTransaction(id, categoryId);
      this.queries.updateTransactionMemo(id, memo);
      this.queries.updateTransactionPayee(id, normalizedPayee);
    });
  }

  /**
   * Rebuild running and account balances of these accounts, e.g. after rows
   * were written back verbatim from an undo journal.
   */
  recalculateAccountBalances(accountIds: number[]): void {
    this.queries.recalculateBalancesForAccounts(accountIds);
  }

  /**
   * UpdateTransaction - Updates a transaction with proper balance recalculation
   * Now supports multi-currency with automatic conversion
   */
  async updateTransaction(
    id: number,
    inflow: MilliUnits,
    outflow: MilliUnits,
    accountId: number,
    categoryId: number,
    date: string,
    memo: string,
    payee?: string
  ): Promise<void> {
    this.queries.assertDateEdit(id, date);
    const transaction = this.getTransactionByID(id);
    const budgetId = transaction.BudgetID;

    const { account, budget } = this.queries.getAccountAndBudget(accountId, budgetId);

    const inflowOriginal = inflow;
    const outflowOriginal = outflow;

    if (account && budget && account.Currency !== budget.DisplayCurrency) {
      const rate = await this.currencyService.getOrFetchRate(
        account.Currency,
        budget.DisplayCurrency,
        date,
        budgetId
      );

      if (!rate) {
        console.warn(
          `No exchange rate available for ${account.Currency} → ${budget.DisplayCurrency} on ${date}`
        );
      }

      inflow = await this.currencyService.convertAmount(
        inflow,
        account.Currency,
        budget.DisplayCurrency,
        date,
        budgetId
      );

      outflow = await this.currencyService.convertAmount(
        outflow,
        account.Currency,
        budget.DisplayCurrency,
        date,
        budgetId
      );
    }

    // No pending-flag handling in updateTransaction; pending recalculation is tracked on add/move flows

    const normalizedPayee = this.resolvePayee(payee, transaction.Payee);

    // Original row, read before the write: the balance recalculation starts at
    // the earlier of its old and new position.
    const oldTxn = this.getTransactionByID(id);
    const followUps = await this.prepareRowFollowUps({
      ...oldTxn,
      InflowConverted: inflow,
      OutflowConverted: outflow,
      InflowNative: inflowOriginal,
      OutflowNative: outflowOriginal,
      CategoryID: categoryId,
      AccountID: accountId,
      Date: date,
      Memo: memo,
      Payee: normalizedPayee ?? undefined,
    });
    atomically(this.db, () => {
      this.queries.updateTransaction(
        id,
        inflow,
        outflow,
        inflowOriginal,
        outflowOriginal,
        categoryId,
        accountId,
        date,
        memo,
        normalizedPayee
      );
      this.queries.unreconcileIfNativeChanged(id, oldTxn);
      // Running balances (converted and native) and the account balance.
      this.recalculateAfterRowEdit(id, oldTxn, accountId, date);
      for (const step of followUps) step();
    });
  }

  /**
   * Writes that must land with an edit of row `after.ID` (given as it will be
   * after the edit), prepared before the write so they can share its DB
   * transaction: a split parent's lines and mirror rows follow its amount,
   * date and account; a transfer's partner leg follows its amount.
   */
  private async prepareRowFollowUps(
    after: Transaction,
    options: { balanceTransfer?: boolean } = {}
  ): Promise<(() => void)[]> {
    const steps: (() => void)[] = [];
    const splitStep = await this.splits.prepareParentChange(after.ID, after);
    if (splitStep) steps.push(splitStep);
    const partnerStep = await this.preparePartnerSync(after);
    if (partnerStep) steps.push(partnerStep);
    // After the partner followed: a transfer's two legs are worth the same in
    // the budget currency (an exact restore puts both legs back by itself).
    const transferId = after.TransferID;
    if (transferId && options.balanceTransfer !== false) {
      steps.push(() => {
        balanceTransferPairs(this.db, { transferIds: [transferId] });
      });
    }
    return steps;
  }

  /**
   * Balances after one row was written in place: `previous` is the row before
   * the write, `accountId` / `date` where it is now. Within one account only
   * the rows from the earlier of the two positions onward can change, so the
   * recalculation starts there. An account move recalculates `accountId` in
   * full (the previous account is left to the caller, as before).
   */
  private recalculateAfterRowEdit(
    id: number,
    previous: Pick<Transaction, 'AccountID' | 'Date'>,
    accountId: number,
    date: string
  ): void {
    if (previous.AccountID !== accountId || typeof date !== 'string') {
      this.queries.recalculateBalances(accountId);
      return;
    }
    const from = typeof previous.Date === 'string' && previous.Date < date ? previous.Date : date;
    this.queries.recalculateBalancesFrom(accountId, from, id);
  }

  /** Apply a Push API patch in account currency, committing all fields together. */
  async updatePushedTransaction(id: number, fields: Record<string, unknown>): Promise<string[]> {
    const allowed = [
      'inflow',
      'outflow',
      'date',
      'memo',
      'payee',
      'categoryId',
      'accountId',
      'cleared',
      'time',
    ];
    const keys = Object.keys(fields);
    if (!keys.length || keys.some((key) => !allowed.includes(key))) {
      throw new ValidationError(
        `"fields" must set at least one of: ${allowed.join(', ')}; unknown fields are not allowed.`
      );
    }
    const previous = this.getTransactionByID(id);
    if (fields.cleared !== undefined && typeof fields.cleared !== 'boolean')
      throw new ValidationError('cleared must be true or false.');
    const structural = keys.some((key) => !['memo', 'payee', 'cleared', 'time'].includes(key));
    let time: string | null | undefined;
    if (fields.time !== undefined) {
      time = parseTimeOfDay(fields.time);
      if (time === undefined) throw new ValidationError('time must be "HH:MM" (24-hour) or null.');
    }
    if (previous.TransferID || (structural && this.queries.getSplitsForTransaction(id).length)) {
      throw new ValidationError(
        'Transfer transactions cannot be patched; split transactions only support memo, payee, cleared and time.'
      );
    }
    const amount = (key: string, fallback: number) => {
      const value = fields[key] === undefined ? fallback : fields[key];
      if (typeof value !== 'number' || value < 0)
        throw new ValidationError(`${key} must be non-negative integer milliunits.`);
      return asMilli(value);
    };
    const inflow = amount('inflow', previous.InflowNative ?? previous.InflowConverted);
    const outflow = amount('outflow', previous.OutflowNative ?? previous.OutflowConverted);
    if (structural && ((inflow > 0 && outflow > 0) || (inflow === 0 && outflow === 0))) {
      throw new ValidationError('Exactly one of inflow or outflow must be non-zero.');
    }
    const identifier = (key: string, fallback: number) => {
      const value = fields[key] === undefined ? fallback : fields[key];
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
        throw new ValidationError(`${key} must be a positive integer.`);
      }
      return value;
    };
    const accountId = identifier('accountId', previous.AccountID);
    const categoryId = identifier('categoryId', previous.CategoryID);
    const { account, budget } = this.queries.getAccountAndBudget(accountId, previous.BudgetID);
    if (!account || !budget || account.BudgetID !== previous.BudgetID) {
      throw new ValidationError('Account must belong to the transaction budget.');
    }
    if (this.categoryService.getCategory(categoryId).BudgetID !== previous.BudgetID) {
      throw new ValidationError('Category must belong to the transaction budget.');
    }
    const date = fields.date === undefined ? previous.Date : fields.date;
    if (
      typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      getLocalDateString(parseDateOnlyLocal(date)!) !== date
    ) {
      throw new ValidationError('date must be a valid YYYY-MM-DD date.');
    }
    if (fields.memo !== undefined && typeof fields.memo !== 'string')
      throw new ValidationError('memo must be a string.');
    if (fields.payee !== undefined && fields.payee !== null && typeof fields.payee !== 'string')
      throw new ValidationError('payee must be a string or null.');
    const memo = fields.memo === undefined ? (previous.Memo ?? '') : (fields.memo as string);
    const payee =
      fields.payee === undefined ? previous.Payee : (fields.payee as string | null)?.trim() || null;
    let inflowConverted = previous.InflowConverted;
    let outflowConverted = previous.OutflowConverted;
    let rate = previous.ExchangeRate;
    let pinned = previous.ExchangeRateOverride;
    const reprice = keys.some((key) => ['inflow', 'outflow', 'accountId', 'date'].includes(key));
    if (reprice) {
      if (account.Currency === budget.DisplayCurrency) {
        rate = 1;
        pinned = false;
      } else if (!(pinned && rate && accountId === previous.AccountID && date === previous.Date)) {
        rate = await this.currencyService.resolveRate(
          account.Currency,
          budget.DisplayCurrency,
          date,
          previous.BudgetID
        );
        pinned = false;
        if (!rate) throw new ValidationError('No exchange rate available for this update.');
      }
      inflowConverted = asMilli(
        convertScaled(inflow, rate || 1, account.Currency, budget.DisplayCurrency)
      );
      outflowConverted = asMilli(
        convertScaled(outflow, rate || 1, account.Currency, budget.DisplayCurrency)
      );
    }
    this.db.transaction(() => {
      this.queries.updateTransactionWithOriginal(
        id,
        inflow,
        outflow,
        inflowConverted,
        outflowConverted,
        categoryId,
        accountId,
        date,
        memo,
        payee ?? null
      );
      this.queries.unreconcileIfNativeChanged(id, previous);
      if (reprice && rate) this.queries.setExchangeRate(id, rate, Boolean(pinned));
      if (payee) this.queries.insertPayee(previous.BudgetID, payee);
      if (previous.AccountID === accountId) {
        this.recalculateAfterRowEdit(id, previous, accountId, date);
      } else {
        this.queries.recalculateBalancesForAccounts([previous.AccountID, accountId]);
      }
      if (typeof fields.cleared === 'boolean') {
        this.queries.setTransactionsCleared([id], fields.cleared);
      }
      if (time !== undefined) this.queries.updateTransactionTime(id, null, time);
    });
    return keys;
  }

  /**
   * DeleteTransaction - Deletes a transaction with proper balance cleanup
   * If the transaction is part of a transfer, deletes both sides automatically
   */
  deleteTransaction(requestedId: number): void {
    // A split-transfer mirror is the other side of its parent's transfer line:
    // like a transfer leg, deleting it deletes the whole split transaction
    // (parent, lines and every mirror), so no line is left without its mirror.
    const id = this.splitParentOfMirror(this.getTransactionByID(requestedId))?.ID ?? requestedId;
    atomically(this.db, () => {
      // 1. Fetch original transaction
      const txn = this.getTransactionByID(id);

      // 2. Check if this is a transfer and find the partner transaction(s)
      let partnerTransactions: Transaction[] = [];
      if (txn.TransferID) {
        debugLog(`🔄 Deleting transfer ${txn.TransferID} - finding partner transactions`);
        partnerTransactions = this.queries
          .getTransactionsByTransferID(txn.TransferID)
          .filter((t) => t.ID !== id);
        debugLog(`Found ${partnerTransactions.length} partner transaction(s) to delete`);
      }

      if (
        !txn.TransferID &&
        this.queries.getSplitsForTransaction(id).some((line) => line.TransferAccountID)
      ) {
        partnerTransactions = this.queries.getSplitMirrorTransactions(txn.ID);
      }

      // 3. Delete the main transaction
      this.queries.deleteTransaction(id);

      // 4. Bump future balances negatively for main transaction (both converted and original)
      const deltaConverted = -(txn.InflowConverted - txn.OutflowConverted);
      const deltaOriginal = -(
        (txn.InflowNative ?? txn.InflowConverted ?? 0) -
        (txn.OutflowNative ?? txn.OutflowConverted ?? 0)
      );

      this.queries.bumpFutureBalances(txn.AccountID, txn.Date, txn.ID, deltaConverted);
      this.queries.bumpFutureBalancesOriginal(txn.AccountID, txn.Date, txn.ID, deltaOriginal);

      // 5. Update account balance for main transaction (both original and converted)
      // When deleting: subtract previous inflows, add back previous outflows
      // We pass outflow as inflow (to add it back) and inflow as outflow (to subtract it)
      this.queries.updateAccountBalance(
        txn.AccountID,
        txn.OutflowNative ?? txn.OutflowConverted ?? 0, // Add back the outflow (pass as inflow param)
        txn.InflowNative ?? txn.InflowConverted ?? 0, // Subtract the inflow (pass as outflow param)
        txn.OutflowConverted ?? 0, // Add back the outflow converted
        txn.InflowConverted ?? 0 // Subtract the inflow converted
      );

      // 6. Delete partner transactions if this was a transfer
      for (const partner of partnerTransactions) {
        debugLog(`🗑️ Deleting partner transaction ${partner.ID} in account ${partner.AccountID}`);

        this.queries.deleteTransaction(partner.ID);

        const partnerDeltaConverted = -(partner.InflowConverted - partner.OutflowConverted);
        const partnerDeltaOriginal = -(
          (partner.InflowNative ?? partner.InflowConverted ?? 0) -
          (partner.OutflowNative ?? partner.OutflowConverted ?? 0)
        );

        this.queries.bumpFutureBalances(
          partner.AccountID,
          partner.Date,
          partner.ID,
          partnerDeltaConverted
        );
        this.queries.bumpFutureBalancesOriginal(
          partner.AccountID,
          partner.Date,
          partner.ID,
          partnerDeltaOriginal
        );

        this.queries.updateAccountBalance(
          partner.AccountID,
          partner.OutflowNative ?? partner.OutflowConverted ?? 0,
          partner.InflowNative ?? partner.InflowConverted ?? 0,
          partner.OutflowConverted ?? 0,
          partner.InflowConverted ?? 0
        );
      }

      if (partnerTransactions.length > 0) {
        debugLog(
          `✅ Deleted transfer ${txn.TransferID} - removed ${partnerTransactions.length + 1} total transactions`
        );
      }

      // If the account has no remaining transactions, recalculate to get a clean zero balance
      // (avoids floating point drift from incremental delta updates)
      const accountIds = new Set([txn.AccountID, ...partnerTransactions.map((p) => p.AccountID)]);
      for (const accountId of accountIds) {
        if (!this.queries.accountHasTransactions(accountId)) {
          this.queries.recalculateBalances(accountId);
        }
      }
    });
  }

  /**
   * Resolve selected transactions and any transfer counterparts that must be
   * deleted with them. Exposed so mutation undo can capture the same set.
   */
  getTransactionsForDelete(ids: number[]): Transaction[] {
    const requested = this.queries.getTransactionsByIDs(ids);
    const parents = requested
      .map((transaction) => this.splitParentOfMirror(transaction))
      .filter((parent): parent is Transaction => parent !== null);
    const selected = [
      ...new Map([...requested, ...parents].map((item) => [item.ID, item])).values(),
    ];
    const transferIds = selected
      .map((transaction) => transaction.TransferID)
      .filter((transferId): transferId is string => Boolean(transferId));
    const transferTransactions = this.queries.getTransactionsByTransferIDs(transferIds);
    const splitMirrors = selected
      .filter(
        (transaction) =>
          !transaction.TransferID &&
          this.queries
            .getSplitsForTransaction(transaction.ID)
            .some((line) => line.TransferAccountID)
      )
      .flatMap((transaction) => this.queries.getSplitMirrorTransactions(transaction.ID));

    return [
      ...new Map(
        [...selected, ...transferTransactions, ...splitMirrors].map((item) => [item.ID, item])
      ).values(),
    ];
  }

  /** The split parent a split-transfer mirror row belongs to, if it still exists. */
  private splitParentOfMirror(transaction: Transaction): Transaction | null {
    const match = /^split_transfer_(\d+)_/.exec(transaction.TransferID ?? '');
    if (!match) return null;
    const parent = this.queries.getTransactionByID(Number(match[1]));
    if (!parent || parent.ID === transaction.ID || parent.TransferID) return null;
    return parent;
  }

  /**
   * Everything deleting `ids` would remove (transfer partners, split lines and
   * mirrors, provenance, links), for an exact undo via restoreTransactions.
   */
  captureRestoreSnapshot(ids: number[]): TransactionRestoreSnapshot {
    return captureRestoreSnapshot(
      this.db,
      this.getTransactionsForDelete(ids).map((transaction) => transaction.ID)
    );
  }

  /** Put back a captured delete exactly (same IDs and state), in one transaction. */
  restoreTransactions(
    snapshot: TransactionRestoreSnapshot,
    { replace = false }: { replace?: boolean } = {}
  ): number[] {
    // Replace (undo of an edit): first remove the rows as they are now, with
    // whatever the edit attached to them (e.g. new mirror rows).
    const current = replace
      ? this.getTransactionsForDelete(snapshot.transactions.map((row) => Number(row.ID))).map(
          (transaction) => transaction.ID
        )
      : [];
    return restoreTransactionSnapshot(this.db, snapshot, current);
  }

  /**
   * Delete a selection atomically, expanding transfer pairs once and
   * recalculating each affected account once.
   */
  deleteTransactions(ids: number[]): void {
    const transactions = this.getTransactionsForDelete(ids);
    if (transactions.length === 0) return;

    const transactionIds = transactions.map((transaction) => transaction.ID);
    const accountIds = [...new Set(transactions.map((transaction) => transaction.AccountID))];

    atomically(this.db, () => {
      this.queries.deleteTransactions(transactionIds);
      this.queries.recalculateBalancesForAccounts(accountIds);
    });
  }

  /**
   * MoveTransactionToNewAccount - Moves a transaction between accounts with balance recalculation
   * Note: This may require re-conversion if the new account has a different currency
   */
  async moveTransactionToNewAccount(transactionId: number, newAccountId: number): Promise<void> {
    const write = await this.prepareMoveToAccount(transactionId, newAccountId);
    atomically(this.db, write);
  }

  /** Conversions for an account move, then the synchronous write (one transaction). */
  private async prepareMoveToAccount(
    transactionId: number,
    newAccountId: number
  ): Promise<() => void> {
    const tx = this.getTransactionByID(transactionId);

    const { account: newAccount, budget } = this.queries.getAccountAndBudget(
      newAccountId,
      tx.BudgetID
    );
    const { account: oldAccount } = this.queries.getAccountAndBudget(tx.AccountID, tx.BudgetID);

    let needsRecalculation = false;
    let newInflowConverted = tx.InflowConverted ?? 0;
    let newOutflowConverted = tx.OutflowConverted ?? 0;
    // New originals in target account currency
    let newInflowOriginal = tx.InflowNative ?? tx.InflowConverted ?? 0;
    let newOutflowOriginal = tx.OutflowNative ?? tx.OutflowConverted ?? 0;

    if (newAccount && oldAccount && budget) {
      needsRecalculation = newAccount.Currency !== oldAccount.Currency;

      if (needsRecalculation) {
        // Determine old originals reliably (fall back by back-calculating from converted if needed)
        let oldInflowOriginal = tx.InflowNative;
        let oldOutflowOriginal = tx.OutflowNative;
        if (oldInflowOriginal == null && (tx.InflowConverted ?? 0) !== 0) {
          // convert from budget to old account currency
          oldInflowOriginal = await this.currencyService.convertAmount(
            tx.InflowConverted,
            budget.DisplayCurrency,
            oldAccount.Currency,
            tx.Date,
            tx.BudgetID
          );
        }
        if (oldOutflowOriginal == null && (tx.OutflowConverted ?? 0) !== 0) {
          oldOutflowOriginal = await this.currencyService.convertAmount(
            tx.OutflowConverted,
            budget.DisplayCurrency,
            oldAccount.Currency,
            tx.Date,
            tx.BudgetID
          );
        }

        // Compute new originals in target account currency
        newInflowOriginal = await this.currencyService.convertAmount(
          oldInflowOriginal ?? ZERO_MILLI,
          oldAccount.Currency,
          newAccount.Currency,
          tx.Date,
          tx.BudgetID
        );
        newOutflowOriginal = await this.currencyService.convertAmount(
          oldOutflowOriginal ?? ZERO_MILLI,
          oldAccount.Currency,
          newAccount.Currency,
          tx.Date,
          tx.BudgetID
        );

        // Now compute converted (budget currency) using target account currency
        if (newAccount.Currency !== budget.DisplayCurrency) {
          newInflowConverted = await this.currencyService.convertAmount(
            newInflowOriginal,
            newAccount.Currency,
            budget.DisplayCurrency,
            tx.Date,
            tx.BudgetID
          );
          newOutflowConverted = await this.currencyService.convertAmount(
            newOutflowOriginal,
            newAccount.Currency,
            budget.DisplayCurrency,
            tx.Date,
            tx.BudgetID
          );
        } else {
          // Target account in budget currency: converted equals originals
          newInflowConverted = newInflowOriginal;
          newOutflowConverted = newOutflowOriginal;
        }
      } else if (newAccount.Currency === budget.DisplayCurrency) {
        // No recalculation needed, and target is budget currency → converted equals originals
        newInflowConverted = tx.InflowNative ?? tx.InflowConverted ?? 0;
        newOutflowConverted = tx.OutflowNative ?? tx.OutflowConverted ?? 0;
        newInflowOriginal = tx.InflowNative ?? tx.InflowConverted ?? 0;
        newOutflowOriginal = tx.OutflowNative ?? tx.OutflowConverted ?? 0;
      }
    }

    // Compute pending flag for this move based on availability of official/manual rates
    let markPendingMove = false;
    if (needsRecalculation && newAccount && oldAccount && budget) {
      const officialOldToNew = await this.currencyService.getLocalRate(
        oldAccount.Currency,
        newAccount.Currency,
        tx.Date,
        tx.BudgetID
      );
      const manualOldToNew = await this.currencyService.getManualRate(
        oldAccount.Currency,
        newAccount.Currency,
        tx.BudgetID
      );
      const officialNewToBudget = await this.currencyService.getLocalRate(
        newAccount.Currency,
        budget.DisplayCurrency,
        tx.Date,
        tx.BudgetID
      );
      const manualNewToBudget = await this.currencyService.getManualRate(
        newAccount.Currency,
        budget.DisplayCurrency,
        tx.BudgetID
      );
      markPendingMove =
        !officialOldToNew || !!manualOldToNew || !officialNewToBudget || !!manualNewToBudget;
    }

    const followUps = await this.prepareRowFollowUps({
      ...tx,
      AccountID: newAccountId,
      InflowConverted: newInflowConverted,
      OutflowConverted: newOutflowConverted,
      InflowNative: newInflowOriginal,
      OutflowNative: newOutflowOriginal,
    });

    return () => {
      const oldAccountId = tx.AccountID;
      const deltaConverted = tx.InflowConverted - tx.OutflowConverted;
      const oldDeltaOriginal =
        (tx.InflowNative ?? tx.InflowConverted ?? 0) -
        (tx.OutflowNative ?? tx.OutflowConverted ?? 0);

      // 2. Remove delta from old account's future balances (both converted and original)
      this.queries.bumpFutureBalances(oldAccountId, tx.Date, tx.ID, -deltaConverted);
      this.queries.bumpFutureBalancesOriginal(oldAccountId, tx.Date, tx.ID, -oldDeltaOriginal);

      // 3. Move transaction to new account (and update converted amounts if needed)
      if (needsRecalculation) {
        this.queries.updateTransaction(
          transactionId,
          newInflowConverted,
          newOutflowConverted,
          newInflowOriginal,
          newOutflowOriginal,
          tx.CategoryID,
          newAccountId,
          tx.Date,
          tx.Memo,
          tx.Payee ?? null
        );
      } else {
        this.queries.moveTransactionToAccount(transactionId, newAccountId);
      }

      // 4. Recalculate new running balances in the new account
      const prevBalanceConverted =
        this.queries.getRunningBalanceBefore(newAccountId, tx.Date, tx.ID) || 0;
      const prevBalanceOriginal =
        this.queries.getRunningBalanceOriginalBefore(newAccountId, tx.Date, tx.ID) || 0;

      const newDeltaConverted = newInflowConverted - newOutflowConverted;
      const newRunningBalanceConverted = prevBalanceConverted + newDeltaConverted;
      const newDeltaOriginal = newInflowOriginal - newOutflowOriginal;
      const newRunningBalanceOriginal = prevBalanceOriginal + newDeltaOriginal;

      // 5. Update the moved transaction's running balances
      this.queries.updateRunningBalance(tx.ID, newRunningBalanceConverted);
      this.queries.updateRunningBalanceOriginal(tx.ID, newRunningBalanceOriginal);

      // 6. Bump future balances in new account
      this.queries.bumpFutureBalances(newAccountId, tx.Date, tx.ID, newDeltaConverted);
      this.queries.bumpFutureBalancesOriginal(newAccountId, tx.Date, tx.ID, newDeltaOriginal);

      // 7. Update account balances (both original and converted)
      this.queries.updateAccountBalance(
        oldAccountId,
        -Number(tx.InflowNative ?? tx.InflowConverted ?? 0),
        -Number(tx.OutflowNative ?? tx.OutflowConverted ?? 0),
        -Number(tx.InflowConverted ?? 0),
        -Number(tx.OutflowConverted ?? 0)
      );
      this.queries.updateAccountBalance(
        newAccountId,
        newInflowOriginal,
        newOutflowOriginal,
        newInflowConverted,
        newOutflowConverted
      );

      if (markPendingMove) this.queries.setConversionPending(tx.ID, true);
      for (const step of followUps) step();
    };
  }

  /**
   * Apply per-row account / category / payee / label edits (the register's
   * batch toolbar) in ONE DB transaction: one synced op and one undo step for
   * the whole selection. Per row the order is account, category, payee, label,
   * as when the edits were sent one by one.
   */
  async editTransactions(edits: TransactionBatchEdit[]): Promise<void> {
    const steps: (() => void)[] = [];
    for (const edit of edits) {
      if (edit.accountId !== undefined) {
        steps.push(await this.prepareMoveToAccount(edit.id, edit.accountId));
      }
      if (edit.categoryId !== undefined) {
        const { categoryId } = edit;
        steps.push(() => this.moveTransactionToNewCategory(edit.id, categoryId));
      }
      if (edit.payee !== undefined) {
        const { payee } = edit;
        steps.push(() => this.setTransactionPayee(this.getTransactionByID(edit.id), payee));
      }
      if (edit.labelId !== undefined) {
        const { labelId } = edit;
        steps.push(() => this.setTransactionLabel(edit.id, labelId));
      }
    }
    atomically(this.db, () => {
      for (const step of steps) step();
    });
  }

  /** Set (or clear, with null) a transaction's label; the label must be in its budget. */
  setTransactionLabel(transactionId: number, labelId: number | null, budgetId?: number): void {
    const next = this.normalizeLabelId(labelId);
    if (next !== null) {
      this.assertLabelBelongsToBudget(
        next,
        budgetId ?? this.getTransactionByID(transactionId).BudgetID
      );
    }
    this.queries.updateTransactionLabel(transactionId, next);
  }

  /**
   * MoveTransactionToNewCategory - Changes the category of a transaction
   */
  moveTransactionToNewCategory(transactionId: number, categoryId: number): void {
    const transaction = this.getTransactionByID(transactionId);
    if (transaction.TransferID) {
      const group = this.getTransactionsByTransferID(transaction.TransferID);
      if (group.length === 2) {
        this.queries.recategorizeTransfer(transaction.TransferID, categoryId);
        return;
      }
    }
    this.queries.recategorizeTransaction(transactionId, categoryId);
  }

  /**
   * ReassignTransactions - Moves all transactions from one category to another
   */
  reassignTransactions(newCategoryId: number, oldCategoryId: number): void {
    const categories = new CategoryService(this.db);
    const source = categories.getCategory(oldCategoryId);
    const destination = categories.getCategory(newCategoryId);
    if (source.BudgetID !== destination.BudgetID) {
      throw new ValidationError('Both categories must belong to the same budget');
    }
    this.queries.reassignTransactionCategories(newCategoryId, oldCategoryId);
  }

  /**
   * GetTransactionsByTransferID - Gets transactions by transfer ID
   */
  getTransactionsByTransferID(transferId: string): Transaction[] {
    return this.queries.getTransactionsByTransferID(transferId);
  }

  /**
   * Records that would lose their link to this transaction if it were deleted and
   * re-created (warranty, recurring occurrence, pending bank review). For a simple
   * two-leg transfer the other leg is included, since reverting deletes it too.
   * Import provenance is not reported: undo snapshots already carry it.
   */
  getTransactionLinks(transactionId: number): TransactionLinks {
    const tx = this.getTransactionByID(transactionId);
    const ids = [tx.ID];
    if (tx.TransferID && !tx.TransferID.startsWith('split_transfer_')) {
      for (const leg of this.queries.getTransactionsByTransferID(tx.TransferID)) {
        if (leg.ID !== tx.ID) ids.push(leg.ID);
      }
    }
    return this.queries.getLinkedRecordFlags(ids);
  }

  getTransferRateDetails(transferId: string): TransferRateDetails | null {
    return loadTransferRateDetails(this.db, transferId);
  }

  /** Enforce that a linked transfer entirely inside the budget has no payee. */
  normalizeTransferPayees(transferId: string): void {
    const linked = this.getTransactionsByTransferID(transferId);
    if (linked.length < 2) return;
    const internal = linked.every((leg) => {
      const { account } = this.queries.getAccountAndBudget(leg.AccountID, leg.BudgetID);
      return account ? isAccountOnBudget(account) : false;
    });
    if (!internal) return;
    atomically(this.db, () => {
      for (const leg of linked) this.queries.updateTransactionPayee(leg.ID, null);
    });
  }

  async updateTransferRate(
    transferId: string,
    rate: number,
    transferRateOverride = true,
    sourceRateOverride?: boolean,
    destinationRateOverride?: boolean
  ): Promise<TransferRateDetails> {
    const current = loadTransferRateDetails(this.db, transferId);
    if (!current) throw new ValidationError('A transfer rate requires exactly two linked legs');

    return applyDirectTransferRate(
      this.db,
      transferId,
      rate,
      (fromCurrency, toCurrency, date, budgetId) =>
        this.currencyService.resolveRate(fromCurrency, toCurrency, date, budgetId),
      {
        sourceOverride: sourceRateOverride ?? current.source.rateOverride,
        destinationOverride: destinationRateOverride ?? current.destination.rateOverride,
        transferOverride: transferRateOverride,
        refreshBudgetRates: true,
      }
    );
  }

  /**
   * Reconciled rows an `updateTransactionColumn(transactionId, columnName,
   * newValue)` call would unlock because their bank amount changes (see
   * TransactionQueries.unreconcileIfNativeChanged): the row itself, a
   * same-currency transfer partner (it mirrors the amount), and split-transfer
   * mirrors (they follow the parent's total). A preview for asking the user
   * first: it does no rate lookups, so an edit that rounds to the same bank
   * amount still counts as a change.
   */
  reconciledRowsUnlockedByEdit(
    transactionId: number,
    columnName: string,
    newValue: unknown
  ): number[] {
    const tx = this.queries.getTransactionByID(transactionId);
    if (!tx) return [];
    const column = columnName.toLowerCase().replace(/_/g, '');
    const value = Number(newValue);
    if (!Number.isFinite(value)) return [];
    const stored: Record<string, number | null | undefined> = {
      inflowconverted: tx.InflowConverted,
      outflowconverted: tx.OutflowConverted,
      inflownative: tx.InflowNative ?? tx.InflowConverted,
      outflownative: tx.OutflowNative ?? tx.OutflowConverted,
    };
    stored.inflow = stored.inflowconverted;
    stored.outflow = stored.outflowconverted;
    stored.infloworiginal = stored.inflownative;
    stored.outfloworiginal = stored.outflownative;

    if (column === 'exchangerate') {
      // Only a transfer leg re-derives its bank amount from a new rate.
      return tx.TransferID && tx.Reconciled && value !== Number(tx.ExchangeRate) ? [tx.ID] : [];
    }
    if (!(column in stored) || value === Number(stored[column] ?? 0)) return [];

    const unlocked = tx.Reconciled ? [tx.ID] : [];
    if (tx.TransferID) {
      const legs = this.queries.getTransactionsByTransferID(tx.TransferID);
      const partner = legs.length === 2 ? legs.find((leg) => leg.ID !== tx.ID) : undefined;
      if (partner?.Reconciled) {
        const currency = (accountId: number) =>
          this.queries.getAccountAndBudget(accountId).account?.Currency;
        if (currency(partner.AccountID) === currency(tx.AccountID)) unlocked.push(partner.ID);
      }
    }
    for (const mirror of this.queries.getSplitMirrorTransactions(tx.ID)) {
      if (mirror.Reconciled) unlocked.push(mirror.ID);
    }
    return unlocked;
  }

  /**
   * Store a cross-currency transfer's exact sent and received amounts; the
   * direct rate follows from them (see applyTransferAmounts). Leg budget-rate
   * overrides are kept unless given.
   */
  async updateTransferAmounts(
    transferId: string,
    sentAmount: number,
    receivedAmount: number,
    sourceRateOverride?: boolean,
    destinationRateOverride?: boolean
  ): Promise<TransferRateDetails> {
    const current = loadTransferRateDetails(this.db, transferId);
    if (!current) throw new ValidationError('A transfer rate requires exactly two linked legs');

    return applyDirectTransferAmounts(
      this.db,
      transferId,
      asMilli(sentAmount),
      asMilli(receivedAmount),
      (fromCurrency, toCurrency, date, budgetId) =>
        this.currencyService.resolveRate(fromCurrency, toCurrency, date, budgetId),
      {
        sourceOverride: sourceRateOverride ?? current.source.rateOverride,
        destinationOverride: destinationRateOverride ?? current.destination.rateOverride,
        refreshBudgetRates: true,
      }
    );
  }

  /**
   * Put a row's amounts and exchange rate back exactly as snapshotted (undo of
   * an amount edit, which re-resolves the rate and drops a manual override).
   * Balances, split lines and a transfer partner follow in the same DB
   * transaction, like an amount edit.
   */
  async restoreAmounts(transactionId: number, amounts: TransactionAmountsSnapshot): Promise<void> {
    const tx = this.getTransactionByID(transactionId);
    const values = {
      InflowNative: asMilli(Number(amounts.InflowNative)),
      OutflowNative: asMilli(Number(amounts.OutflowNative)),
      InflowConverted: asMilli(Number(amounts.InflowConverted)),
      OutflowConverted: asMilli(Number(amounts.OutflowConverted)),
      ExchangeRate: amounts.ExchangeRate ?? null,
      ExchangeRateOverride: Boolean(amounts.ExchangeRateOverride),
    };
    const followUps = await this.prepareRowFollowUps({ ...tx, ...values } as Transaction, {
      balanceTransfer: false,
    });
    this.db.transaction(() => {
      run(
        this.db,
        `UPDATE transactions
         SET InflowNative = ?, OutflowNative = ?, InflowConverted = ?, OutflowConverted = ?,
             ExchangeRate = ?, ExchangeRateOverride = ?
         WHERE ID = ?`,
        values.InflowNative,
        values.OutflowNative,
        values.InflowConverted,
        values.OutflowConverted,
        values.ExchangeRate,
        values.ExchangeRateOverride ? 1 : 0,
        transactionId
      );
      this.recalculateAfterRowEdit(transactionId, tx, tx.AccountID, tx.Date);
      for (const step of followUps) step();
    });
  }

  /**
   * Prepare the partner-leg update for a transfer leg edit (two-leg transfers
   * only); `main` is the edited leg as it will be after the edit. The returned
   * step runs in the edit's own DB transaction, so both legs change together.
   * - Same currency: the partner mirrors the bank amount (inflow <-> outflow);
   *   its budget value follows its own rate when the user set one, else the
   *   edited leg's value.
   * - Different currencies, the sent (outflow) leg's amount edited in place:
   *   the received amount scales in proportion, so the transfer keeps the
   *   direct rate it had (120 -> 150 sent turns 80 received into 100). See
   *   scaledPartner for how the partner is valued.
   * - Different currencies, any other amount edit (the received leg, a sent
   *   amount from or to zero, a direction flip or an account move): each leg
   *   holds its own bank amount, so the partner's amounts stay as they are
   *   and the direct rate the two legs imply changes instead (it now comes
   *   from amounts the user entered, so it is marked as overridden on both
   *   legs). Editing the received leg is how a user records what the bank
   *   actually delivered.
   * - A reconciled partner whose bank amount changes goes back to uncleared.
   * - Date, memo, payee, and label remain specific to each leg. Category
   *   edits are synchronized separately by moveTransactionToNewCategory.
   * - Recalculates partner account balances to keep running balances consistent.
   * Skips if there are not exactly two transactions for the TransferID (e.g., split mirrors).
   */
  private async preparePartnerSync(main: Transaction): Promise<(() => void) | null> {
    if (!main.TransferID) return null;
    // Split mirrors share their parent's key, so two of them can look like a
    // transfer pair; they are no partners of each other (the parent drives them).
    if (main.TransferID.startsWith('split_transfer_')) return null;
    const group = this.getTransactionsByTransferID(main.TransferID);
    // Only sync simple two-leg transfers; avoid split-transfer groups
    if (!group || group.length !== 2) return null;
    const partner = group.find((t) => t.ID !== main.ID);
    if (!partner) return null;

    const { account: mainAcc } = this.queries.getAccountAndBudget(main.AccountID, main.BudgetID);
    const { account: partnerAcc, budget } = this.queries.getAccountAndBudget(
      partner.AccountID,
      main.BudgetID
    );
    if (!mainAcc || !partnerAcc || !budget) return null;
    const internalOnBudgetTransfer = isAccountOnBudget(mainAcc) && isAccountOnBudget(partnerAcc);

    if (mainAcc.Currency !== partnerAcc.Currency) {
      const before = this.getTransactionByID(main.ID);
      const amountChanged =
        (before.InflowNative ?? before.InflowConverted) !==
          (main.InflowNative ?? main.InflowConverted) ||
        (before.OutflowNative ?? before.OutflowConverted) !==
          (main.OutflowNative ?? main.OutflowConverted);
      const scaled = amountChanged
        ? await this.scaledPartner(before, main, partner, partnerAcc.Currency, budget)
        : null;
      return () => {
        if (scaled) {
          if (scaled.rate !== null) this.queries.setExchangeRate(partner.ID, scaled.rate, false);
          this.queries.updateTransactionWithOriginal(
            partner.ID,
            scaled.native,
            ZERO_MILLI,
            scaled.converted,
            ZERO_MILLI,
            partner.CategoryID,
            partner.AccountID,
            partner.Date,
            partner.Memo,
            internalOnBudgetTransfer ? null : (partner.Payee ?? null)
          );
          this.queries.unreconcileIfNativeChanged(partner.ID, partner);
          this.queries.recalculateBalancesFrom(partner.AccountID, partner.Date, partner.ID);
        } else if (amountChanged) {
          run(
            this.db,
            `UPDATE transactions SET TransferRateOverride = 1 WHERE ID IN (?, ?)`,
            main.ID,
            partner.ID
          );
        }
        if (internalOnBudgetTransfer) {
          this.queries.updateTransactionPayee(main.ID, null);
          this.queries.updateTransactionPayee(partner.ID, null);
        }
      };
    }

    // Same currency: the partner mirrors the bank amount (inflow <-> outflow),
    // 50 EUR sent is 50 EUR received. Its budget value mirrors the edited
    // leg's, unless the user set the partner's own rate; either way the pair
    // is balanced afterwards (see transfer-balance.ts).
    const pInflowOriginal = main.OutflowNative ?? main.OutflowConverted ?? ZERO_MILLI;
    const pOutflowOriginal = main.InflowNative ?? main.InflowConverted ?? ZERO_MILLI;
    let pInflowConverted = main.OutflowConverted ?? ZERO_MILLI;
    let pOutflowConverted = main.InflowConverted ?? ZERO_MILLI;
    const partnerForeign = partnerAcc.Currency !== budget.DisplayCurrency;
    const partnerKeepsRate = Boolean(
      partnerForeign && partner.ExchangeRateOverride && partner.ExchangeRate
    );
    if (partnerKeepsRate) {
      pInflowConverted = asMilli(
        convertScaled(
          pInflowOriginal,
          partner.ExchangeRate as number,
          partnerAcc.Currency,
          budget.DisplayCurrency
        )
      );
      pOutflowConverted = asMilli(
        convertScaled(
          pOutflowOriginal,
          partner.ExchangeRate as number,
          partnerAcc.Currency,
          budget.DisplayCurrency
        )
      );
    }

    return () => {
      // A partner without its own rate is valued like the edited leg.
      if (partnerForeign && !partnerKeepsRate) {
        const rate = this.getTransactionByID(main.ID).ExchangeRate ?? null;
        if (rate) this.queries.setExchangeRate(partner.ID, rate, false);
      }
      this.queries.updateTransactionWithOriginal(
        partner.ID,
        pInflowOriginal,
        pOutflowOriginal,
        pInflowConverted,
        pOutflowConverted,
        partner.CategoryID,
        partner.AccountID,
        partner.Date,
        partner.Memo,
        internalOnBudgetTransfer ? null : (partner.Payee ?? null)
      );
      this.queries.unreconcileIfNativeChanged(partner.ID, partner);
      if (internalOnBudgetTransfer) this.queries.updateTransactionPayee(main.ID, null);
      this.queries.recalculateBalancesFrom(partner.AccountID, partner.Date, partner.ID);
    };
  }

  /**
   * The received leg of a cross-currency transfer whose sent leg `before`
   * becomes `main` (same account, outflow before and after, neither zero):
   * its native amount scaled by new / old sent in exact integer arithmetic.
   * Its budget value follows the way the row was valued: a leg with a rate
   * override keeps that rate (as a transfer with typed amounts has), a leg in
   * the budget currency is its native amount, any other converts at the
   * resolved rate for its date, like an amount edit of that row (`rate`: the
   * rate to store, null to keep the row's). Null for any other edit (the
   * partner then keeps its amount, see preparePartnerSync).
   */
  private async scaledPartner(
    before: Transaction,
    main: Transaction,
    partner: Transaction,
    partnerCurrency: string,
    budget: { DisplayCurrency: string }
  ): Promise<{ native: MilliUnits; converted: MilliUnits; rate: number | null } | null> {
    const oldSent = Number(before.OutflowNative ?? before.OutflowConverted ?? 0);
    const newSent = Number(main.OutflowNative ?? main.OutflowConverted ?? 0);
    const received = Number(partner.InflowNative ?? partner.InflowConverted ?? 0);
    const sentOnly = (row: Transaction) =>
      Number(row.InflowNative ?? row.InflowConverted ?? 0) === 0;
    if (
      main.AccountID !== before.AccountID ||
      !(oldSent > 0) ||
      !(newSent > 0) ||
      !sentOnly(before) ||
      !sentOnly(main) ||
      !(received > 0) ||
      Number(partner.OutflowNative ?? partner.OutflowConverted ?? 0) !== 0
    ) {
      return null;
    }
    const native = asMilli(scaleMagnitude(received, oldSent, newSent));
    if (partnerCurrency === budget.DisplayCurrency)
      return { native, converted: native, rate: null };
    if (partner.ExchangeRateOverride && partner.ExchangeRate) {
      const converted = asMilli(
        convertScaled(native, partner.ExchangeRate, partnerCurrency, budget.DisplayCurrency)
      );
      return { native, converted, rate: null };
    }
    const converted = await this.currencyService.convertAmount(
      native,
      partnerCurrency,
      budget.DisplayCurrency,
      partner.Date,
      partner.BudgetID
    );
    const rate = await this.currencyService.resolveRate(
      partnerCurrency,
      budget.DisplayCurrency,
      partner.Date,
      partner.BudgetID
    );
    return { native, converted, rate: rate || null };
  }

  /**
   * UpdateTransactionFromBudgetCurrency - Updates when user edits in budget currency
   * This back-calculates the original amount from the budget currency amount
   */
  async updateTransactionFromBudgetCurrency(
    transactionId: number,
    inflowBudget: MilliUnits,
    outflowBudget: MilliUnits,
    accountId: number,
    categoryId: number,
    date: string,
    memo: string,
    payee?: string
  ): Promise<void> {
    return this.applyAmountEdit(
      transactionId,
      'budget-currency',
      inflowBudget,
      outflowBudget,
      accountId,
      categoryId,
      date,
      memo,
      payee
    );
  }

  /**
   * UpdateTransactionOriginal - Updates original amounts and recalculates converted amounts
   * This handles updates when the user is editing in account currency
   */
  async updateTransactionOriginal(
    transactionId: number,
    inflowOriginal: MilliUnits,
    outflowOriginal: MilliUnits,
    accountId: number,
    categoryId: number,
    date: string,
    memo: string,
    payee?: string
  ): Promise<void> {
    return this.applyAmountEdit(
      transactionId,
      'account-currency',
      inflowOriginal,
      outflowOriginal,
      accountId,
      categoryId,
      date,
      memo,
      payee
    );
  }

  /**
   * Shared scaffolding for the two amount-edit flavors. `editedIn` picks the
   * rate path: 'budget-currency' back-calculates the original amounts from a
   * budget-currency edit; 'account-currency' converts an original-amount edit
   * into budget amounts. The two paths deliberately stay separate — they use
   * different rate sources and rounding directions.
   */
  private async applyAmountEdit(
    transactionId: number,
    editedIn: 'budget-currency' | 'account-currency',
    inflow: MilliUnits,
    outflow: MilliUnits,
    accountId: number,
    categoryId: number,
    date: string,
    memo: string,
    payee?: string
  ): Promise<void> {
    const { write } = await this.prepareAmountEdit(
      transactionId,
      editedIn,
      inflow,
      outflow,
      accountId,
      categoryId,
      date,
      memo,
      payee
    );
    atomically(this.db, write);
  }

  /**
   * Rate lookups for an amount edit, then the synchronous write. `after` is the
   * row as the write leaves it. Without `followUps` the caller takes care of
   * split lines and partner legs itself.
   */
  private async prepareAmountEdit(
    transactionId: number,
    editedIn: 'budget-currency' | 'account-currency',
    inflow: MilliUnits,
    outflow: MilliUnits,
    accountId: number,
    categoryId: number,
    date: string,
    memo: string,
    payee?: string,
    { followUps: withFollowUps = true }: { followUps?: boolean } = {}
  ): Promise<{ after: Transaction; write: () => void }> {
    const { account, budget } = this.queries.getAccountAndBudget(accountId);

    if (!account) {
      throw new NotFoundError('Account', accountId);
    }

    if (!budget) {
      throw new NotFoundError('Budget', account.BudgetID);
    }

    const existingTransaction = this.getTransactionByID(transactionId);

    const normalizedPayee = this.resolvePayee(payee, existingTransaction.Payee);

    // Same-currency default: original and converted amounts coincide.
    let inflowOriginal = inflow;
    let outflowOriginal = outflow;
    let inflowConverted = inflow;
    let outflowConverted = outflow;
    let newRate: number | null = null;

    if (account.Currency !== budget.DisplayCurrency) {
      if (editedIn === 'budget-currency') {
        const rate = await this.currencyService.getOrFetchRate(
          account.Currency,
          budget.DisplayCurrency,
          date,
          account.BudgetID
        );

        if (!rate) {
          console.warn(
            `No exchange rate available for ${account.Currency} → ${budget.DisplayCurrency} on ${date}`
          );
        }

        // Back-calculate original amounts (inverse conversion) and store the
        // exchange rate on the transaction
        if (rate) {
          inflowOriginal = asMilli(
            convertScaled(inflow, 1 / rate, budget.DisplayCurrency, account.Currency)
          );
          outflowOriginal = asMilli(
            convertScaled(outflow, 1 / rate, budget.DisplayCurrency, account.Currency)
          );
          newRate = rate;
        }
      } else {
        inflowConverted = await this.currencyService.convertAmount(
          inflow,
          account.Currency,
          budget.DisplayCurrency,
          date,
          account.BudgetID
        );

        outflowConverted = await this.currencyService.convertAmount(
          outflow,
          account.Currency,
          budget.DisplayCurrency,
          date,
          account.BudgetID
        );

        const rate = await this.currencyService.resolveRate(
          account.Currency,
          budget.DisplayCurrency,
          date,
          account.BudgetID
        );
        if (rate) newRate = rate;
      }
    }

    const after: Transaction = {
      ...existingTransaction,
      InflowNative: inflowOriginal ?? ZERO_MILLI,
      OutflowNative: outflowOriginal ?? ZERO_MILLI,
      InflowConverted: inflowConverted ?? ZERO_MILLI,
      OutflowConverted: outflowConverted ?? ZERO_MILLI,
      CategoryID: categoryId,
      AccountID: accountId,
      Date: date,
      Memo: memo ?? '',
      Payee: normalizedPayee ?? undefined,
    };
    const followUps = withFollowUps ? await this.prepareRowFollowUps(after) : [];

    const write = () => {
      if (newRate !== null) this.queries.setExchangeRate(transactionId, newRate, false);
      this.queries.updateTransactionWithOriginal(
        transactionId,
        inflowOriginal ?? 0,
        outflowOriginal ?? 0,
        inflowConverted ?? 0,
        outflowConverted ?? 0,
        categoryId,
        accountId,
        date,
        memo ?? '',
        normalizedPayee ?? null
      );
      this.queries.unreconcileIfNativeChanged(transactionId, existingTransaction);

      this.recalculateAfterRowEdit(transactionId, existingTransaction, accountId, date);
      for (const step of followUps) step();
    };
    return { after, write };
  }

  /**
   * The parent of a split-editor save as it will be after the save (see
   * saveSplitTransaction), and the step that writes its new total. No writes.
   */
  private async planSplitParent(
    transactionId: number,
    input: Pick<SplitSaveInput, 'amount' | 'exactAmount'>
  ): Promise<{ after: Transaction; writeParent: () => void }> {
    const before = this.getTransactionByID(transactionId);
    if (before.TransferID) throw new ValidationError('Transfer transactions cannot be split.');
    let after: Transaction = before;
    let writeParent: () => void = () => undefined;

    if (input.exactAmount) {
      const exact = input.exactAmount;
      after = {
        ...before,
        InflowNative: exact.InflowNative ?? undefined,
        OutflowNative: exact.OutflowNative ?? undefined,
        InflowConverted: exact.InflowConverted,
        OutflowConverted: exact.OutflowConverted,
      };
      writeParent = () => {
        run(
          this.db,
          `UPDATE transactions
              SET InflowNative = ?, OutflowNative = ?, InflowConverted = ?, OutflowConverted = ?,
                  ExchangeRate = ?, ExchangeRateOverride = ?
            WHERE ID = ?`,
          exact.InflowNative ?? null,
          exact.OutflowNative ?? null,
          exact.InflowConverted,
          exact.OutflowConverted,
          exact.ExchangeRate ?? null,
          exact.ExchangeRateOverride ? 1 : 0,
          transactionId
        );
        this.recalculateAfterRowEdit(transactionId, before, before.AccountID, before.Date);
      };
    } else if (input.amount) {
      const { inflow, outflow, currency } = input.amount;
      const current =
        currency === 'native'
          ? (before.InflowNative ?? before.InflowConverted) -
            (before.OutflowNative ?? before.OutflowConverted)
          : before.InflowConverted - before.OutflowConverted;
      if (inflow - outflow !== current) {
        const prepared = await this.prepareAmountEdit(
          transactionId,
          currency === 'native' ? 'account-currency' : 'budget-currency',
          inflow,
          outflow,
          before.AccountID,
          before.CategoryID,
          before.Date,
          before.Memo ?? '',
          undefined,
          { followUps: false }
        );
        after = prepared.after;
        writeParent = prepared.write;
      }
    }

    return { after, writeParent };
  }

  /**
   * IDs of reconciled split mirrors a split-editor save would unlock (their
   * bank amount changes, so they go back to uncleared), for the editor to ask
   * first. The parent's own row is checked by reconciledRowsUnlockedByEdit.
   */
  async splitSaveUnlocksMirrors(transactionId: number, input: SplitSaveInput): Promise<number[]> {
    if (!input.splits.length) return [];
    const { after } = await this.planSplitParent(transactionId, input);
    return this.splits.mirrorsUnlockedBySave(transactionId, splitParentOf(after), input.splits);
  }

  /**
   * Save a split transaction from the split editor in ONE DB transaction:
   * optionally a new parent total (`amount`, in account or budget currency;
   * `exactAmount` puts back stored values verbatim, for undo), then the lines
   * (an empty list clears the split).
   */
  async saveSplitTransaction(transactionId: number, input: SplitSaveInput): Promise<void> {
    const { after, writeParent } = await this.planSplitParent(transactionId, input);
    const batch = this.createWriteBatch();
    const parentRef = batch.queue(() => {
      writeParent();
      return transactionId;
    }, splitParentOf(after));
    if (input.splits.length) {
      await this.splits.upsertSplits({ batchIndex: parentRef }, input.splits, batch);
    } else {
      batch.queue(() => this.splits.clearSplitsNow(transactionId));
    }
    batch.commit();
  }

  /**
   * UpdateTransactionColumn - Updates a specific column of a transaction with complex balance logic
   * This is a simplified version of the Go method - the full implementation would be quite complex
   */
  async updateTransactionColumn(
    transactionId: number,
    columnName: string,
    newValue: string | number | null,
    exchangeRateOverride?: boolean
  ): Promise<void> {
    const transaction = this.getTransactionByID(transactionId);
    const col = columnName.toLowerCase().replace(/_/g, '');

    switch (col) {
      case 'inflowconverted':
      case 'inflow': // legacy pre-045 name
        // When updating the converted amount (budget currency), we need to back-calculate the original.
        // asMilli doubles as the op-boundary guard: a decimal amount arriving in
        // an op payload throws here instead of being written to an integer column.
        await this.updateTransactionFromBudgetCurrency(
          transactionId,
          asMilli(Number(newValue ?? 0)),
          transaction.OutflowConverted ?? ZERO_MILLI,
          transaction.AccountID,
          transaction.CategoryID,
          transaction.Date,
          transaction.Memo ?? ''
        );
        break;
      case 'outflowconverted':
      case 'outflow': // legacy pre-045 name
        // When updating the converted amount (budget currency), we need to back-calculate the original
        await this.updateTransactionFromBudgetCurrency(
          transactionId,
          transaction.InflowConverted ?? ZERO_MILLI,
          asMilli(Number(newValue ?? 0)),
          transaction.AccountID,
          transaction.CategoryID,
          transaction.Date,
          transaction.Memo ?? ''
        );
        break;
      case 'inflownative':
      case 'infloworiginal': // legacy pre-045 name
        // When updating original amount, we need to recalculate the converted amount
        await this.updateTransactionOriginal(
          transactionId,
          asMilli(Number(newValue ?? 0)),
          transaction.OutflowNative ?? transaction.OutflowConverted ?? ZERO_MILLI,
          transaction.AccountID,
          transaction.CategoryID,
          transaction.Date,
          transaction.Memo ?? ''
        );
        break;
      case 'outflownative':
      case 'outfloworiginal': // legacy pre-045 name
        // When updating original amount, we need to recalculate the converted amount
        await this.updateTransactionOriginal(
          transactionId,
          transaction.InflowNative ?? transaction.InflowConverted ?? ZERO_MILLI,
          asMilli(Number(newValue ?? 0)),
          transaction.AccountID,
          transaction.CategoryID,
          transaction.Date,
          transaction.Memo ?? ''
        );
        break;
      case 'categoryid':
        if (this.queries.isOnBudgetToOnBudgetTransfer(transactionId)) {
          throw new ValidationError(
            'On-budget transfer categories are managed automatically and cannot be recategorized'
          );
        }
        this.moveTransactionToNewCategory(transactionId, parseInt(newValue as string));
        break;
      case 'labelid': {
        const parsed =
          typeof newValue === 'number'
            ? newValue
            : typeof newValue === 'string'
              ? parseInt(newValue, 10)
              : NaN;
        const nextLabelId = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
        this.setTransactionLabel(transactionId, nextLabelId, transaction.BudgetID);
        break;
      }
      case 'date':
        assertTransactionDate(newValue);
        if (transaction.TransferID) {
          this.queries.updateTransactionDate(transactionId, newValue as string);
          this.recalculateAfterRowEdit(
            transactionId,
            transaction,
            transaction.AccountID,
            newValue as string
          );
        } else {
          await this.updateTransaction(
            transactionId,
            transaction.InflowNative ?? transaction.InflowConverted ?? 0,
            transaction.OutflowNative ?? transaction.OutflowConverted ?? 0,
            transaction.AccountID,
            transaction.CategoryID,
            newValue as string,
            transaction.Memo ?? ''
          );
        }
        break;
      case 'memo':
        this.queries.updateTransactionMemo(transactionId, newValue as string);
        break;
      case 'time':
        this.setTransactionTime(transactionId, newValue);
        break;
      case 'payee':
        this.setTransactionPayee(transaction, newValue);
        break;
      case 'accountid':
        await this.moveTransactionToNewAccount(transactionId, newValue as number);
        break;
      case 'exchangerate': {
        const newRate = Number(newValue);
        assertValidExchangeRate(newRate);
        const overrideFlag = (exchangeRateOverride ?? true) ? 1 : 0;

        const tx = this.getTransactionByID(transactionId);
        const { account: rateAccount, budget: rateBudget } = this.queries.getAccountAndBudget(
          tx.AccountID
        );
        const accountCurrency = rateAccount?.Currency ?? rateBudget?.DisplayCurrency ?? '';
        const budgetCurrency = rateBudget?.DisplayCurrency ?? accountCurrency;

        // A split mirror with an entered received amount keeps that (native)
        // amount like a regular row: the rate re-derives its budget value.
        if (tx.TransferID && !isPinnedMirror(tx)) {
          // Transfer leg: the budget-currency (converted) amount is the anchor — it is the
          // value moved between the two legs and must stay put. Overriding the rate only
          // changes how much account-currency that value corresponds to, so we hold
          // InflowConverted/OutflowConverted fixed and re-derive the originals. (Without this, raising the rate
          // would inflate the incoming leg's converted amount instead of correcting the
          // original amount the user actually received.)
          const inflowConverted = tx.InflowConverted ?? 0;
          const outflowConverted = tx.OutflowConverted ?? 0;
          // money / rate -> round back to integer storage units before storing
          const newInflowOriginal = newRate
            ? convertScaled(inflowConverted, 1 / newRate, budgetCurrency, accountCurrency)
            : inflowConverted;
          const newOutflowOriginal = newRate
            ? convertScaled(outflowConverted, 1 / newRate, budgetCurrency, accountCurrency)
            : outflowConverted;

          const followUp = await this.splits.prepareParentChange(transactionId, {
            ...tx,
            InflowNative: newInflowOriginal,
            OutflowNative: newOutflowOriginal,
          });
          atomically(this.db, () => {
            run(
              this.db,
              `
              UPDATE transactions
              SET InflowNative = ?, OutflowNative = ?,
                  ExchangeRate = ?, ExchangeRateOverride = ?
              WHERE ID = ?
            `,
              newInflowOriginal,
              newOutflowOriginal,
              newRate,
              overrideFlag,
              transactionId
            );
            this.queries.unreconcileIfNativeChanged(transactionId, tx);
            if (!this.accountHasUnsafeTransactionAmounts(tx.AccountID)) {
              this.queries.recalculateBalancesFrom(tx.AccountID, tx.Date, tx.ID);
            }
            followUp?.();
          });
        } else {
          // Regular transaction: the original (account-currency) amount is ground truth, so
          // overriding the rate re-derives the budget-currency converted amount.
          const inflowOrig = tx.InflowNative ?? tx.InflowConverted ?? 0;
          const outflowOrig = tx.OutflowNative ?? tx.OutflowConverted ?? 0;
          const newInflow = convertScaled(inflowOrig, newRate, accountCurrency, budgetCurrency);
          const newOutflow = convertScaled(outflowOrig, newRate, accountCurrency, budgetCurrency);

          // A split parent's lines follow the re-derived amount (A20).
          const followUp = await this.splits.prepareParentChange(transactionId, {
            ...tx,
            InflowConverted: newInflow,
            OutflowConverted: newOutflow,
          });
          atomically(this.db, () => {
            run(
              this.db,
              `
              UPDATE transactions
              SET InflowConverted = ?, OutflowConverted = ?,
                  ExchangeRate = ?, ExchangeRateOverride = ?
              WHERE ID = ?
            `,
              newInflow,
              newOutflow,
              newRate,
              overrideFlag,
              transactionId
            );
            if (!this.accountHasUnsafeTransactionAmounts(tx.AccountID)) {
              this.queries.recalculateBalancesFrom(tx.AccountID, tx.Date, tx.ID);
            }
            followUp?.();
          });
        }
        break;
      }
      default:
        throw new ValidationError(`Unsupported column: ${columnName}`);
    }
  }

  /**
   * Set or clear a row's time of day ('HH:MM'; empty clears it). Display and
   * same-day order only: balances, budgets and duplicate checks use the date.
   * A transfer's legs share the time, and a split parent's transfer mirrors
   * follow it.
   */
  setTransactionTime(transactionId: number, value: unknown): void {
    const time = normalizeTimeOfDay(value);
    let transaction = this.getTransactionByID(transactionId);
    // A split-transfer mirror belongs to its parent: set the time there, so
    // the parent and all its mirrors keep one time.
    const mirrorOf = /^split_transfer_(\d+)_/.exec(transaction.TransferID ?? '')?.[1];
    if (mirrorOf) transaction = this.getTransactionByID(Number(mirrorOf));
    atomically(this.db, () =>
      this.queries.updateTransactionTime(transaction.ID, transaction.TransferID || null, time)
    );
  }

  /** Payee edit; a transfer entirely inside the budget keeps no payee on either leg. */
  private setTransactionPayee(transaction: Transaction, newValue: unknown): void {
    if (this.isInternalOnBudgetTransfer(transaction)) {
      const linked = this.getTransactionsByTransferID(transaction.TransferID!);
      atomically(this.db, () => {
        for (const leg of linked) this.queries.updateTransactionPayee(leg.ID, null);
      });
      return;
    }
    if (typeof newValue === 'string' && newValue.trim()) {
      this.queries.insertPayee(transaction.BudgetID, newValue.trim());
    }
    this.queries.updateTransactionPayee(
      transaction.ID,
      typeof newValue === 'string' ? newValue.trim() || null : null
    );
  }

  private isInternalOnBudgetTransfer(transaction: Transaction): boolean {
    if (!transaction.TransferID) return false;
    const linked = this.getTransactionsByTransferID(transaction.TransferID);
    if (linked.length < 2) return false;
    return linked.every((leg) => {
      const { account } = this.queries.getAccountAndBudget(leg.AccountID, leg.BudgetID);
      return account ? isAccountOnBudget(account) : false;
    });
  }

  /**
   * Existing databases may contain more than one corrupt conversion. Allow
   * each offending rate to be repaired independently; balances are rebuilt
   * automatically as soon as the final unsafe source/converted amount is gone.
   */
  private accountHasUnsafeTransactionAmounts(accountId: number): boolean {
    const max = Number.MAX_SAFE_INTEGER;
    const result = getRow<{ count: number }>(
      this.db,
      `
      SELECT COUNT(*) AS count
      FROM transactions
      WHERE AccountID = ?
        AND (
          typeof(InflowConverted) <> 'integer' OR InflowConverted > ? OR InflowConverted < ? OR
          typeof(OutflowConverted) <> 'integer' OR OutflowConverted > ? OR OutflowConverted < ? OR
          (InflowNative IS NOT NULL AND (typeof(InflowNative) <> 'integer' OR InflowNative > ? OR InflowNative < ?)) OR
          (OutflowNative IS NOT NULL AND (typeof(OutflowNative) <> 'integer' OR OutflowNative > ? OR OutflowNative < ?))
        )
    `,
      accountId,
      max,
      -max,
      max,
      -max,
      max,
      -max,
      max,
      -max
    );
    return Number(result?.count ?? 0) > 0;
  }

  /**
   * GetTransactionsByCategoryAndMonth - Gets transactions for a specific category and month
   *
   * This method is specific to TypeScript implementation to support the spending drawer
   */
  getTransactionsByCategoryAndMonth(
    budgetId: number,
    categoryName: string,
    month: string
  ): GetTransactionsByCategoryAndMonthRow[] {
    return this.queries.getTransactionsByCategoryAndMonth(budgetId, categoryName, month);
  }

  getTransactionsByCategoryAndRange(
    budgetId: number,
    categoryId: number | null,
    startDate: string,
    endDate: string,
    accountIds?: number[]
  ): GetTransactionsByCategoryAndMonthRow[] {
    return this.queries.getTransactionsByCategoryAndRange(
      budgetId,
      categoryId,
      startDate,
      endDate,
      accountIds
    );
  }

  /**
   * ReconcileAccount - Locks transactions up to `reconcileDate` (default today)
   * as reconciled and stamps the account. `clearedOnly` locks just cleared
   * rows; without it every row is locked (legacy behaviour for older ops).
   */
  reconcileAccount(
    accountId: number,
    reconcileDate?: string,
    options: { clearedOnly?: boolean } = {}
  ): ReconcileResult {
    const date = reconcileDate || getLocalDateString();
    const timestamp = clock.date().toISOString();
    const clearedOnly = options.clearedOnly ?? false;

    return atomically(this.db, () => {
      const previous = getRow<{ ReconciledAt: string | null }>(
        this.db,
        `SELECT ReconciledAt FROM accounts WHERE ID = ?`,
        accountId
      );
      const affected = allRows<{ ID: number; Cleared: number }>(
        this.db,
        `SELECT ID, Cleared FROM transactions
          WHERE AccountID = ? AND Date <= ? AND Reconciled = FALSE
          ${clearedOnly ? 'AND Cleared = TRUE' : ''}`,
        accountId,
        date
      );
      this.queries.markTransactionsAsReconciled(accountId, date, clearedOnly);
      this.queries.updateAccountReconciledAt(accountId, timestamp);
      return {
        reconciledIds: affected.map((row) => row.ID),
        newlyClearedIds: affected.filter((row) => !row.Cleared).map((row) => row.ID),
        previousReconciledAt: previous?.ReconciledAt ?? null,
      };
    });
  }

  /**
   * Reverse a reconcile: unlock exactly the rows it locked, unclear the ones it
   * cleared, and restore the account's previous ReconciledAt.
   */
  unreconcileAccount(accountId: number, reconcile: ReconcileResult): void {
    this.db.transaction(() => {
      this.queries.unmarkTransactionsAsReconciled(accountId, reconcile.reconciledIds);
      this.queries.setTransactionsCleared(reconcile.newlyClearedIds, false);
      this.queries.updateAccountReconciledAt(accountId, reconcile.previousReconciledAt);
    });
  }

  /**
   * Mark transactions cleared or uncleared; reconciled ones are left locked.
   * Returns the IDs that changed.
   */
  setTransactionsCleared(ids: number[], cleared: boolean): number[] {
    if (ids.length === 0) return [];
    let changed: number[] = [];
    this.db.transaction(() => {
      changed = this.queries.setTransactionsCleared(ids, cleared);
    });
    return changed;
  }

  /**
   * ensureDebtAccountCategory - Ensures a per-account linked category exists for a debt account
   * Creates the category under the "Liabilities" group with the account's name
   * Updates the account's metadata with the linked_category_id
   * Returns the category ID
   */
  private ensureDebtAccountCategory(debtAccountId: number, budgetId: number): number {
    const account = getRow<{ ID: number; Name: string; Metadata: string }>(
      this.db,
      'SELECT ID, Name, Metadata FROM accounts WHERE ID = ?',
      debtAccountId
    );

    if (!account) {
      throw new NotFoundError(`Debt account ${debtAccountId} not found`);
    }

    let metadata: Record<string, unknown> = {};
    try {
      metadata = JSON.parse(account.Metadata || '{}');
      if (metadata.linked_category_id) {
        return metadata.linked_category_id as number;
      }
    } catch {
      // Metadata parsing failed, continue to create category
    }

    // Ensure the "Liabilities" group exists, then create the category with the
    // account name (e.g., "Chase CC")
    const categoryId = this.categoryService.addCategory(
      ensureCategoryGroup(this.categoryService, budgetId, 'Liabilities'),
      budgetId,
      account.Name,
      `Linked category for ${account.Name} debt payments`
    );

    const updatedMetadata = { ...metadata, linked_category_id: categoryId };
    run(
      this.db,
      'UPDATE accounts SET Metadata = ? WHERE ID = ?',
      JSON.stringify(updatedMetadata),
      debtAccountId
    );

    debugLog(
      `✅ Created linked category "${account.Name}" (ID: ${categoryId}) for debt account ${debtAccountId}`
    );

    return categoryId;
  }

  /**
   * UpdateTransferMemosForAccountRename - Updates all transfer memos when an account is renamed
   * Updates "Transfer from {oldName}" and "Transfer to {oldName}" patterns
   */
  updateTransferMemosForAccountRename(budgetId: number, oldName: string, newName: string): void {
    this.queries.updateTransferMemosForAccountRename(budgetId, oldName, newName);
  }

  /** Newest uncategorized transactions (split parents excluded), newest first. */
  getRecentUncategorizedTransactions(budgetId: number, limit: number): GetAllTransactions[] {
    return this.queries.getRecentUncategorizedTransactions(budgetId, limit);
  }

  /**
   * Aggregated per-account ledger rows for balance-history charts; see
   * {@link TransactionQueries.getBalanceHistoryRows}.
   */
  getBalanceHistoryRows(
    budgetId: number,
    fromDate: string,
    bucket: BalanceHistoryBucket
  ): BalanceHistoryRow[] {
    return this.queries.getBalanceHistoryRows(budgetId, fromDate, bucket);
  }
}
