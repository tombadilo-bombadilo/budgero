import { AccountTypeLabel } from '@entities/account/ui/AccountTypeLabel';
import { track } from '@shared/lib/analytics/track';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useParams } from 'react-router-dom';
import { EditAccountDialog } from '@features/account-management/ui/EditAccountDialog';
import { AccountNote } from '@features/account-management/ui/AccountNote';
import { ReconcileAccountDialog } from '@features/account-management/ui/ReconcileAccountDialog';
import { useReconcileStale } from '@features/transactions/ui/reconciled-edit';
import { useCategories } from '@entities/category/api/useCategories';
import { useRevaluationSummary } from '@entities/currency/api/useRevaluationSummary';
import { useAccounts } from '@entities/account/api/useAccounts';
import {
  useAccountTransactionPages,
  useAccountTransactionsForSearch,
  useAccountTransactionSummary,
} from '@entities/transaction/api/queries';
import {
  useProjectedTransactions,
  useRecurringOccurrences,
} from '@entities/recurring/api/useRecurringTransactions';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useUiStore } from '@shared/store/useUiStore';
import { Wallet, CheckCircle2, AlertTriangle } from 'lucide-react';
import { TooltipProvider } from '@shared/ui/tooltip';
import { PayoffSimulator } from '@features/debt/ui/PayoffSimulator';
import { RecurringTransactionEditor } from '@features/recurring/ui/RecurringTransactionEditor';
import { formatDateISO } from '@shared/lib/date-utils';
import { formatSafeMilli } from '@shared/lib/currency/milli';
import { useFormatMaskedAmount } from '@shared/lib/privacy/useMaskedLocalizer';
import { CenteredLoader } from '@shared/ui/CenteredLoader';
import { isSafeStorageAmount } from '@budgero/core/browser';
import { Alert, AlertDescription, AlertTitle } from '@shared/ui/alert';
import { hasUnsafeTransactionMoney } from '@entities/transaction/lib/money-integrity';

import { formatExchangeRate } from '@entities/currency/lib/exchange-rate-format';
import { AccountGlyph } from '@entities/account/ui/AccountGlyph';
import { BankSyncButton } from '@features/bank-sync';
import { formatPlainDate } from '@shared/lib/date-format';
import { useAccountDateRange } from './hooks/useAccountDateRange';
import { useAccountMetrics } from './hooks/useAccountMetrics';
import { useJumpToTransaction } from './hooks/useJumpToTransaction';
import { useRecurringEditorFromTransaction } from './hooks/useRecurringEditorFromTransaction';
import { useTransactionStatsCallbacks } from './hooks/useTransactionStatsCallbacks';
import { mergeProjectedTransactions } from './hooks/projected-register';
import {
  computeLiabilityInfo,
  convertLiabilityInfoToBudgetCurrency,
  calculateTransactionStats,
  shouldSyncSelectedAccount,
  showsDebtDetails,
} from './account-page.utils';
import { AccountHeader } from './components/AccountHeader';
import { MobileRegisterSummary } from './components/MobileRegisterSummary';
import { ValueChangeStat } from './components/ValueChangeStat';
import { ExchangeRateChangeRow } from './components/ExchangeRateChangeRow';
import { AccountSummaryCards } from './components/AccountSummaryCards';
import { AccountDateRangeControls } from './components/AccountDateRangeControls';
import { AccountTransactionsSection } from './components/AccountTransactionsSection';

/** Rates to read, not to compute with: six decimals at most. */
const formatRateForDisplay = (rate: number) => formatExchangeRate(rate, 6);

export default function AccountPage() {
  const { t } = useLingui();

  const { accountId } = useParams<{ accountId: string }>();
  const numericId = Number(accountId);
  const { mobilePageStats, filteredStats, handleMobilePageChange, handleFilteredStatsChange } =
    useTransactionStatsCallbacks();

  const {
    dateRange,
    handleDateRangeChange,
    periodLabel,
    isMobileDatePickerOpen,
    setIsMobileDatePickerOpen,
    isDesktopDatePickerOpen,
    setIsDesktopDatePickerOpen,
  } = useAccountDateRange();

  const {
    accountLocalizer,
    globalLocalizer,
    selectedBudget,
    selectedAccount: currentStoreAccount,
    setSelectedAccount,
    transactionCurrencyDisplay,
  } = useUiStore();

  const { data: accounts = [], isLoading: isAccountsLoading } = useAccounts(
    selectedBudget?.ID || 0
  );

  const selectedAccount = useMemo(
    () => accounts.find((acc) => acc.ID === numericId) || null,
    [accounts, numericId]
  );
  // An edit changed the reconciled balance since the last reconcile.
  const reconcileStale = useReconcileStale(selectedAccount);

  const [isRegisterFilterActive, setIsRegisterFilterActive] = useState(false);
  const registerRange = useMemo(() => {
    const from = dateRange?.from ? formatDateISO(dateRange.from) : undefined;
    const toSource = dateRange?.to ?? dateRange?.from;
    return { from, to: toSource ? formatDateISO(toSource) : undefined };
  }, [dateRange]);
  const transactionPages = useAccountTransactionPages(
    numericId,
    registerRange.from,
    registerRange.to
  );
  const searchTransactions = useAccountTransactionsForSearch(
    numericId,
    registerRange.from,
    registerRange.to,
    isRegisterFilterActive
  );
  const { data: transactionSummary, isLoading: isTransactionSummaryLoading } =
    useAccountTransactionSummary(numericId, registerRange.from, registerRange.to);
  const pagedTransactions = useMemo(
    () => transactionPages.data?.pages.flatMap((page) => page.rows) ?? [],
    [transactionPages.data]
  );
  const allTransactionsData = useMemo(
    () =>
      isRegisterFilterActive ? (searchTransactions.data ?? pagedTransactions) : pagedTransactions,
    [isRegisterFilterActive, pagedTransactions, searchTransactions.data]
  );
  const isTransactionsLoading = transactionPages.isLoading || isTransactionSummaryLoading;
  const { fetchNextPage } = transactionPages;
  const handleLoadMoreTransactions = useCallback(async () => {
    await fetchNextPage();
  }, [fetchNextPage]);

  const {
    balanceAccountToday,
    balanceConvertedToday,
    displayBalanceToday,
    displayClearedBalance,
    transactionsData,
  } = useAccountMetrics({
    selectedAccount,
    allTransactionsData,
    dateRange,
    transactionCurrencyDisplay,
  });

  // Fetch categories (needed for transaction display/editing)
  const { data: categories = [] } = useCategories(selectedBudget?.ID || 0);
  const isForeignCurrency =
    !!selectedAccount &&
    !!selectedBudget &&
    selectedAccount.Currency !== selectedBudget.DisplayCurrency;
  const { data: revaluationSummary } = useRevaluationSummary(
    isForeignCurrency ? (selectedAccount?.ID ?? 0) : 0
  );

  // Posted occurrences link a real transaction back to its recurring series.
  const { data: postedOccurrences = [] } = useRecurringOccurrences(
    selectedAccount?.BudgetID || selectedBudget?.ID || 0,
    { status: ['ready'], accountId: numericId || undefined }
  );

  // Scheduled occurrences projected into the register, with inline mark
  // ready / skip actions. They strictly follow the register range, so future
  // occurrences only show when the range extends past today.
  const projectedOptions = useMemo(
    () => ({
      accountId: numericId || undefined,
      fromDate: registerRange.from,
      toDate: registerRange.to,
    }),
    [numericId, registerRange]
  );
  const { data: projectedTransactions = [] } = useProjectedTransactions(
    selectedAccount?.BudgetID || selectedBudget?.ID || 0,
    projectedOptions
  );

  const recurringIdByTransactionId = useMemo(() => {
    const map = new Map<number, number>();
    for (const occurrence of postedOccurrences) {
      if (occurrence.transactionId != null) {
        map.set(occurrence.transactionId, occurrence.recurringTransactionId);
      }
    }
    return map;
  }, [postedOccurrences]);

  const registerRows = useMemo(() => {
    const merged = mergeProjectedTransactions(
      transactionsData,
      allTransactionsData,
      projectedTransactions
    );
    if (!recurringIdByTransactionId.size) return merged;
    return merged.map((row) => {
      const recurringId = row.IsProjected ? undefined : recurringIdByTransactionId.get(row.ID);
      return recurringId === undefined ? row : { ...row, RecurringTransactionID: recurringId };
    });
  }, [transactionsData, allTransactionsData, projectedTransactions, recurringIdByTransactionId]);
  const unsafeTransactionCount = useMemo(
    () =>
      (transactionSummary?.UnsafeTransactionCount ?? 0) +
      projectedTransactions.filter(hasUnsafeTransactionMoney).length,
    [projectedTransactions, transactionSummary?.UnsafeTransactionCount]
  );
  const hasUnsafeAccountBalance = Boolean(
    selectedAccount &&
    [selectedAccount.BalanceNative, selectedAccount.BalanceConverted].some(
      (value) => value != null && !isSafeStorageAmount(value)
    )
  );
  const hasStoredMoneyIntegrityIssue = unsafeTransactionCount > 0 || hasUnsafeAccountBalance;
  const integrityKind = !hasStoredMoneyIntegrityIssue
    ? null
    : unsafeTransactionCount > 0
      ? 'transactions'
      : 'account_balance';
  useEffect(() => {
    if (integrityKind) track('money_integrity_warning_shown', { kind: integrityKind });
  }, [integrityKind, numericId]);
  const recurringEditor = useRecurringEditorFromTransaction({
    budgetId: selectedAccount?.BudgetID || selectedBudget?.ID || 0,
    accountId: numericId,
  });

  const currentFormatter =
    transactionCurrencyDisplay === 'budget' ? globalLocalizer : accountLocalizer;
  const formatAmount = useFormatMaskedAmount(currentFormatter);
  // Stored amounts are integer milliunits; convert at this display boundary.
  const formatMilliAmount = (m: number) => formatSafeMilli({ format: formatAmount }, m);
  // Revaluation deltas are budget-currency values by definition — formatting
  // them in the account currency would read as lost/gained holdings.
  const formatBudgetAmount = useFormatMaskedAmount(globalLocalizer);
  const formatBudgetMilliAmount = (m: number) => formatSafeMilli({ format: formatBudgetAmount }, m);
  const maskedFormatter = useMemo(
    () =>
      ({
        format: (value: number) => formatAmount(value),
      }) as Intl.NumberFormat,
    [formatAmount]
  );

  const liabilityInfo = useMemo(
    () => computeLiabilityInfo(selectedAccount, balanceAccountToday),
    [selectedAccount, balanceAccountToday]
  );

  const displayLiabilityInfo = useMemo(() => {
    if (hasStoredMoneyIntegrityIssue) return null;
    if (!liabilityInfo || !selectedAccount) return liabilityInfo;
    if (!showsDebtDetails(selectedAccount)) return null;
    if (transactionCurrencyDisplay === 'budget' && selectedAccount.BalanceConverted !== undefined) {
      const conversionRate =
        balanceAccountToday !== 0 ? Math.abs(balanceConvertedToday / balanceAccountToday) : 1;
      return convertLiabilityInfoToBudgetCurrency(liabilityInfo, conversionRate);
    }
    return liabilityInfo;
  }, [
    liabilityInfo,
    selectedAccount,
    transactionCurrencyDisplay,
    balanceAccountToday,
    balanceConvertedToday,
    hasStoredMoneyIntegrityIssue,
  ]);

  const transactionStats = useMemo(() => {
    // Search materializes the complete selected range, so its client-filtered
    // totals remain exact. The normal register uses database aggregates.
    if (isRegisterFilterActive && !searchTransactions.isFetching && filteredStats) {
      return {
        recentCount: filteredStats.transactionCount,
        totalInflow: filteredStats.totalInflow,
        totalOutflow: filteredStats.totalOutflow,
      };
    }
    if (mobilePageStats) {
      return calculateTransactionStats(registerRows, mobilePageStats, transactionCurrencyDisplay);
    }
    const projectedTotals = projectedTransactions.reduce(
      (totals, transaction) => {
        totals.inflow +=
          transactionCurrencyDisplay === 'budget'
            ? transaction.InflowConverted
            : (transaction.InflowNative ?? transaction.InflowConverted);
        totals.outflow +=
          transactionCurrencyDisplay === 'budget'
            ? transaction.OutflowConverted
            : (transaction.OutflowNative ?? transaction.OutflowConverted);
        return totals;
      },
      { inflow: 0, outflow: 0 }
    );
    return {
      recentCount: (transactionSummary?.TransactionCount ?? 0) + projectedTransactions.length,
      totalInflow:
        ((transactionCurrencyDisplay === 'budget'
          ? transactionSummary?.TotalInflowConverted
          : transactionSummary?.TotalInflowNative) ?? 0) + projectedTotals.inflow,
      totalOutflow:
        ((transactionCurrencyDisplay === 'budget'
          ? transactionSummary?.TotalOutflowConverted
          : transactionSummary?.TotalOutflowNative) ?? 0) + projectedTotals.outflow,
    };
  }, [
    filteredStats,
    isRegisterFilterActive,
    mobilePageStats,
    projectedTransactions,
    registerRows,
    searchTransactions.isFetching,
    transactionCurrencyDisplay,
    transactionSummary,
  ]);
  const hasMoneyIntegrityIssue =
    hasStoredMoneyIntegrityIssue ||
    !isSafeStorageAmount(displayBalanceToday) ||
    !isSafeStorageAmount(transactionStats.totalInflow) ||
    !isSafeStorageAmount(transactionStats.totalOutflow);

  useEffect(() => {
    if (!isNaN(numericId) && shouldSyncSelectedAccount(selectedAccount, currentStoreAccount)) {
      setSelectedAccount(selectedAccount);
    }
  }, [numericId, selectedAccount, currentStoreAccount, setSelectedAccount]);

  useJumpToTransaction(transactionsData.length);

  if (isAccountsLoading) {
    return <CenteredLoader className="flex-1 p-4" label={t`Loading account information...`} />;
  }

  if (!selectedAccount && !isAccountsLoading) {
    return (
      <div className="flex-1 p-4 flex items-center justify-center">
        <div className="text-center">
          <div className="w-16 h-16 rounded-full bg-muted/30 flex items-center justify-center mb-4 mx-auto">
            <Wallet className="w-8 h-8 text-muted-foreground" />
          </div>
          <p className="text-lg font-medium text-muted-foreground mb-2">
            <Trans>Account not found</Trans>
          </p>
          <p className="text-sm text-muted-foreground/70">
            <Trans>The account you're looking for doesn't exist or has been deleted.</Trans>
          </p>
        </div>
      </div>
    );
  }

  return (
    <TooltipProvider>
      <div className="flex-1 bg-muted/30 sm:bg-background">
        {/* Mobile Header */}
        <div className="md:hidden px-3 py-3 space-y-3">
          <div className="flex items-center gap-2">
            <AccountGlyph
              type={selectedAccount?.Type}
              currency={selectedAccount?.Currency}
              variant="chip"
              className="size-9 rounded-xl"
            />
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-base font-semibold">{selectedAccount?.Name}</h1>
              <p className="text-[0.6875rem] text-muted-foreground">
                <AccountTypeLabel type={selectedAccount?.Type} />
                {' · '}
                {selectedAccount?.Currency}
                {selectedAccount?.ReconciledAt && (
                  <Trans>
                    {' '}
                    · Reconciled {formatPlainDate(new Date(selectedAccount.ReconciledAt))}
                  </Trans>
                )}
                {reconcileStale && (
                  <span className="text-amber-700 dark:text-amber-400">
                    {' · '}
                    <Trans>Reconciled balance changed, reconcile again</Trans>
                  </span>
                )}
              </p>
            </div>
            {selectedAccount && (
              <EditAccountDialog
                budgetId={selectedBudget?.ID || 0}
                selectedAccount={selectedAccount}
              />
            )}
            {selectedAccount && (
              <BankSyncButton
                budgetId={selectedAccount.BudgetID}
                accountId={selectedAccount.ID}
                currency={selectedAccount.Currency}
              />
            )}
          </div>
          <MobileRegisterSummary
            balances={{
              current: formatMilliAmount(displayBalanceToday),
              cleared: formatMilliAmount(displayClearedBalance),
            }}
            inflow={formatMilliAmount(transactionStats.totalInflow)}
            outflow={formatMilliAmount(transactionStats.totalOutflow)}
            dateRange={dateRange}
            periodLabel={periodLabel}
            open={isMobileDatePickerOpen}
            onOpenChange={setIsMobileDatePickerOpen}
            onDateRangeChange={handleDateRangeChange}
            valueChangeSlot={
              revaluationSummary &&
              revaluationSummary.total !== 0 &&
              selectedAccount &&
              selectedBudget ? (
                <ValueChangeStat
                  accountId={selectedAccount.ID}
                  summary={revaluationSummary}
                  onBudget={Boolean(selectedAccount.OnBudget)}
                  formatBudgetMilliAmount={formatBudgetMilliAmount}
                  formatRate={formatRateForDisplay}
                  accountCurrency={selectedAccount.Currency}
                  budgetCurrency={selectedBudget.DisplayCurrency}
                  size="sm"
                  variant="row"
                />
              ) : null
            }
          />

          {displayLiabilityInfo && (
            <div className="overflow-hidden rounded-xl border border-border/60 bg-card">
              {balanceAccountToday > 0 ? (
                <div className="flex items-start gap-2.5 px-3 py-2.5">
                  <div className="mt-0.5 shrink-0 text-success">
                    <CheckCircle2 className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-success">
                      <Trans>Paid off!</Trans>
                    </div>
                    <div className="text-[0.6875rem] text-muted-foreground">
                      <Trans>This liability has a positive balance.</Trans>
                    </div>
                  </div>
                </div>
              ) : (
                <PayoffSimulator
                  key={numericId}
                  outstanding={displayLiabilityInfo.outstanding}
                  apr={displayLiabilityInfo.apr}
                  aprSchedule={displayLiabilityInfo.aprSchedule}
                  nextAprChange={displayLiabilityInfo.nextAprChange}
                  minPayment={displayLiabilityInfo.minPayment}
                  formatter={maskedFormatter}
                  initial={displayLiabilityInfo.minPayment}
                  className="rounded-[inherit] px-3 py-2.5"
                />
              )}
            </div>
          )}

          {selectedAccount && (
            <AccountNote
              key={selectedAccount.ID}
              account={selectedAccount}
              budgetId={selectedBudget?.ID || 0}
            />
          )}
        </div>

        {/* Desktop Header */}
        <div className="hidden md:block px-6 pt-4 pb-3 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <AccountHeader
              accountName={selectedAccount?.Name || ''}
              accountType={selectedAccount?.Type || ''}
              accountCurrency={selectedAccount?.Currency || ''}
              reconciledAt={selectedAccount?.ReconciledAt}
              reconcileStale={reconcileStale}
            />
            <div className="flex shrink-0 items-center gap-2">
              <AccountDateRangeControls
                dateRange={dateRange}
                periodLabel={periodLabel}
                open={isDesktopDatePickerOpen}
                onOpenChange={setIsDesktopDatePickerOpen}
                onDateRangeChange={handleDateRangeChange}
                variant="desktop"
              />
              {selectedAccount && (
                <BankSyncButton
                  budgetId={selectedAccount.BudgetID}
                  accountId={selectedAccount.ID}
                  currency={selectedAccount.Currency}
                />
              )}
              {selectedAccount && (
                <EditAccountDialog
                  budgetId={selectedBudget?.ID || 0}
                  selectedAccount={selectedAccount}
                />
              )}
            </div>
          </div>
          <AccountSummaryCards
            accountId={numericId}
            displayBalanceToday={displayBalanceToday}
            displayClearedBalance={displayClearedBalance}
            transactionStats={transactionStats}
            displayLiabilityInfo={displayLiabilityInfo}
            balanceAccountToday={balanceAccountToday}
            formatter={maskedFormatter}
            valueChangeSlot={
              revaluationSummary &&
              revaluationSummary.total !== 0 &&
              selectedAccount &&
              selectedBudget ? (
                <ValueChangeStat
                  accountId={selectedAccount.ID}
                  summary={revaluationSummary}
                  onBudget={Boolean(selectedAccount.OnBudget)}
                  formatBudgetMilliAmount={formatBudgetMilliAmount}
                  formatRate={formatRateForDisplay}
                  accountCurrency={selectedAccount.Currency}
                  budgetCurrency={selectedBudget.DisplayCurrency}
                  size="md"
                />
              ) : null
            }
            actionsSlot={
              selectedAccount ? (
                <ReconcileAccountDialog
                  account={selectedAccount}
                  budgetId={selectedBudget?.ID || 0}
                />
              ) : null
            }
          />
          {selectedAccount && (
            <AccountNote
              key={selectedAccount.ID}
              account={selectedAccount}
              budgetId={selectedBudget?.ID || 0}
            />
          )}
        </div>

        {hasMoneyIntegrityIssue && (
          <div className="px-3 pb-3 md:px-6">
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>
                <Trans>Exchange-rate data needs attention</Trans>
              </AlertTitle>
              <AlertDescription>
                {unsafeTransactionCount > 0
                  ? plural(unsafeTransactionCount, {
                      one: `# transaction contains an amount outside Budgero's exact money range. Correct the exchange rate in the highlighted row; the converted amount and account balance will then be recalculated.`,
                      other: `# transactions contain an amount outside Budgero's exact money range. Correct the exchange rate in the highlighted row; the converted amount and account balance will then be recalculated.`,
                    })
                  : t`This account balance is outside Budgero’s exact money range. Correct the offending transaction exchange rate to recalculate it.`}
              </AlertDescription>
            </Alert>
          </div>
        )}

        {selectedAccount &&
          selectedBudget &&
          selectedAccount.Currency !== selectedBudget.DisplayCurrency && (
            <div className="px-3 pb-3 md:px-6">
              <ExchangeRateChangeRow
                accountId={selectedAccount.ID}
                summary={revaluationSummary}
                onBudget={Boolean(selectedAccount.OnBudget)}
                formatBudgetMilliAmount={formatBudgetMilliAmount}
                accountCurrency={selectedAccount.Currency}
                budgetCurrency={selectedBudget.DisplayCurrency}
              />
            </div>
          )}

        {/* Transactions Section */}
        <div className="flex-1 md:px-6 space-y-6">
          <AccountTransactionsSection
            isTransactionsLoading={isTransactionsLoading}
            transactionsData={registerRows}
            accountId={numericId}
            onMobilePageChange={handleMobilePageChange}
            onCreateRecurringFromSelection={recurringEditor.openFromTransaction}
            categories={categories}
            onDateRangeChange={handleDateRangeChange}
            onFilteredStatsChange={handleFilteredStatsChange}
            onFilterModeChange={setIsRegisterFilterActive}
            totalTransactionCount={
              (transactionSummary?.TransactionCount ?? 0) + projectedTransactions.length
            }
            uncategorizedCount={transactionSummary?.UncategorizedCount ?? 0}
            unclearedCount={transactionSummary?.UnclearedCount ?? 0}
            hasMoreTransactions={Boolean(transactionPages.hasNextPage)}
            isLoadingMoreTransactions={transactionPages.isFetchingNextPage}
            onLoadMoreTransactions={handleLoadMoreTransactions}
            headerActions={
              selectedAccount && (
                <ReconcileAccountDialog
                  account={selectedAccount}
                  budgetId={selectedBudget?.ID || 0}
                />
              )
            }
            hideDesktopActionsRow
          />
        </div>
      </div>
      <RecurringTransactionEditor
        open={recurringEditor.open}
        mode="create"
        onOpenChange={recurringEditor.setOpen}
        budgetId={selectedAccount?.BudgetID || selectedBudget?.ID || 0}
        accounts={accounts.filter((a) => !a.Archived)}
        categories={categories}
        initialValues={recurringEditor.initialValues}
        onSubmit={recurringEditor.handleSubmit}
        isSubmitting={recurringEditor.isSubmitting}
      />
    </TooltipProvider>
  );
}
