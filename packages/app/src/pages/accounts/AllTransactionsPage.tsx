import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo } from 'react';
import { useUiStore } from '@shared/store/useUiStore';

import { extractDateKey, formatDateISO } from '@shared/lib/date-utils';
import { List, ArrowUpRight, ArrowDownRight } from 'lucide-react';
import { TooltipProvider } from '@shared/ui/tooltip';
import { TransactionsTable } from '@features/transactions';
import { useAllTransactionsDetailed } from '@entities/transaction/api/useTransactions';
import { useCategories } from '@entities/category/api/useCategories';
import { useAccounts } from '@entities/account/api/useAccounts';
import { RecurringTransactionEditor } from '@features/recurring/ui/RecurringTransactionEditor';
import { useFormatMaskedAmount } from '@shared/lib/privacy/useMaskedLocalizer';
import { asMilli, toDecimal } from '@shared/lib/currency/milli';
import { CenteredLoader } from '@shared/ui/CenteredLoader';
import { useIsMobile } from '@shared/hooks/useIsMobile';
import { isTightMobileLayout } from '@features/budget-planning/ui/mobile-table-columns';
import { cn } from '@shared/lib/utils';
import { AccountDateRangeControls } from './components/AccountDateRangeControls';
import { FlowStat } from './components/FlowStat';
import { useAccountDateRange } from './hooks/useAccountDateRange';
import { useJumpToTransaction } from './hooks/useJumpToTransaction';
import { useRecurringEditorFromTransaction } from './hooks/useRecurringEditorFromTransaction';
import { useTransactionStatsCallbacks } from './hooks/useTransactionStatsCallbacks';

export default function AllTransactionsPage() {
  const { t } = useLingui();
  const isMobile = useIsMobile();
  const mobileBudgetLayout = useUiStore((s) => s.mobileBudgetLayout);
  const isTightLayout = isMobile && isTightMobileLayout(mobileBudgetLayout);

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

  const { selectedBudget } = useUiStore();
  const formatDecimalAmount = useFormatMaskedAmount();
  // Stats below are integer milliunit sums; convert at this display boundary.
  const formatAmount = (m: number) => formatDecimalAmount(toDecimal(asMilli(m)));

  const { data, isLoading: isTransactionsLoading } = useAllTransactionsDetailed(
    selectedBudget?.ID || 0
  );
  const allTransactionsData = useMemo(() => data ?? [], [data]);

  // Fetch categories for semantic search
  const { data: categories = [] } = useCategories(selectedBudget?.ID || 0);
  const { data: accounts = [] } = useAccounts(selectedBudget?.ID || 0);

  const recurringEditor = useRecurringEditorFromTransaction({
    budgetId: selectedBudget?.ID || 0,
  });

  const transactionsData = useMemo(() => {
    if (!dateRange?.from || !dateRange?.to) return allTransactionsData;

    // Compare YYYY-MM-DD keys as strings — parsing t.Date with new Date()
    // anchors it to UTC and excludes range-edge days west of UTC.
    const fromKey = formatDateISO(dateRange.from);
    const toKey = formatDateISO(dateRange.to);

    return allTransactionsData.filter((t) => {
      const dayKey = extractDateKey(t.Date);
      return dayKey >= fromKey && dayKey <= toKey;
    });
  }, [allTransactionsData, dateRange]);

  const transactionStats = useMemo(() => {
    // If we have filtered stats from TransactionsTable (which includes semantic search filters), use those
    if (filteredStats) {
      return {
        recentCount: filteredStats.transactionCount,
        totalInflow: filteredStats.totalInflow,
        totalOutflow: filteredStats.totalOutflow,
      };
    }

    // Fallback to calculating from transactionsData (date-filtered only)
    let totalInflow = 0;
    let totalOutflow = 0;

    transactionsData.forEach((t) => {
      // Always use budget currency (InflowConverted/OutflowConverted) for All Transactions view
      totalInflow += t.InflowConverted || 0;
      totalOutflow += t.OutflowConverted || 0;
    });

    return {
      recentCount: transactionsData.length,
      totalInflow,
      totalOutflow,
    };
  }, [transactionsData, filteredStats]);

  useJumpToTransaction(transactionsData.length);

  if (isTransactionsLoading) {
    return <CenteredLoader className="flex-1 p-4" label={t`Loading transactions...`} />;
  }

  const netAmount = transactionStats.totalInflow - transactionStats.totalOutflow;
  const tightHeaderActions = (
    <>
      <AccountDateRangeControls
        dateRange={dateRange}
        periodLabel={periodLabel}
        open={isMobileDatePickerOpen}
        onOpenChange={setIsMobileDatePickerOpen}
        onDateRangeChange={handleDateRangeChange}
        variant="mobile"
        compact
      />
      <div className="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-md border border-border/60 bg-card px-1.5 py-0.5 text-xs shadow-sm">
        <span className="shrink-0 text-[0.625rem] uppercase tracking-wide text-muted-foreground">
          <Trans>Net</Trans>
        </span>
        <span className="min-w-0 truncate text-[0.6875rem] font-semibold tabular-nums">
          {formatAmount(netAmount)}
        </span>
      </div>
    </>
  );

  const transactionsTable = (
    <TransactionsTable
      initialData={transactionsData}
      dataLoading={isTransactionsLoading}
      hideAccountColumn={false}
      onMobilePageChange={handleMobilePageChange}
      forceBudgetCurrency
      hideSecondaryAmounts
      categories={categories}
      onDateRangeChange={handleDateRangeChange}
      onFilteredStatsChange={handleFilteredStatsChange}
      onCreateRecurringFromSelection={recurringEditor.openFromTransaction}
      headerActions={isTightLayout ? tightHeaderActions : undefined}
    />
  );

  return (
    <TooltipProvider>
      {isTightLayout ? (
        // Same shell as Planning Tight: fixed height + internal scroll so the
        // date range / overview chrome can pin under the top bar.
        <div
          className={cn(
            'flex flex-col px-0 pt-0 pb-0',
            'h-[calc(100dvh-var(--app-topbar-height,4rem)-var(--mobile-bottom-nav-height,96px))]'
          )}
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {transactionsTable}
          </div>
        </div>
      ) : (
        <div className="flex-1 bg-muted/30 sm:bg-background">
          {/* Mobile Header */}
          <div className="sm:hidden px-3 pt-3 pb-1">
            <div className="flex items-center gap-2 mb-2">
              <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                <List className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <h1 className="text-sm font-bold text-foreground">
                  <Trans>All Transactions</Trans>
                </h1>
                <p className="text-[0.625rem] text-muted-foreground">
                  {mobilePageStats
                    ? t`Page ${mobilePageStats.pageNumber + 1}/${mobilePageStats.totalPages}`
                    : `${transactionStats.recentCount} transactions`}
                </p>
              </div>
            </div>

            <div className="mb-2">
              <AccountDateRangeControls
                dateRange={dateRange}
                periodLabel={periodLabel}
                open={isMobileDatePickerOpen}
                onOpenChange={setIsMobileDatePickerOpen}
                onDateRangeChange={handleDateRangeChange}
                variant="mobile"
              />
            </div>

            <div className="flex items-center gap-4 mb-2">
              <FlowStat
                icon={ArrowUpRight}
                label={t`Inflow`}
                value={formatAmount(transactionStats.totalInflow)}
                color="success"
                size="sm"
              />
              <FlowStat
                icon={ArrowDownRight}
                label={t`Outflow`}
                value={formatAmount(transactionStats.totalOutflow)}
                color="destructive"
                size="sm"
              />
            </div>
          </div>

          {/* Desktop Header */}
          <div className="hidden sm:block px-6 pt-4 pb-2">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                  <List className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h1 className="text-lg font-bold text-foreground">
                    <Trans>All Transactions</Trans>
                  </h1>
                  <p className="text-xs text-muted-foreground">
                    <Trans>{transactionStats.recentCount} transactions across all accounts</Trans>
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <AccountDateRangeControls
                  dateRange={dateRange}
                  periodLabel={periodLabel}
                  open={isDesktopDatePickerOpen}
                  onOpenChange={setIsDesktopDatePickerOpen}
                  onDateRangeChange={handleDateRangeChange}
                  variant="desktop"
                />
              </div>
            </div>

            <div className="flex items-center gap-6 mb-4">
              <FlowStat
                icon={ArrowUpRight}
                label={t`Inflow`}
                value={formatAmount(transactionStats.totalInflow)}
                color="success"
                tooltip={t`Total inflow from ${transactionStats.recentCount} transactions`}
              />

              <FlowStat
                icon={ArrowDownRight}
                label={t`Outflow`}
                value={formatAmount(transactionStats.totalOutflow)}
                color="destructive"
                tooltip={t`Total outflow from ${transactionStats.recentCount} transactions`}
              />
            </div>
          </div>

          {/* Transactions Section */}
          <div className="flex-1 space-y-6 sm:px-6">
            {/* Keep the table mounted while a transfer saves: it hosts the add dialog,
              and Quick Add keeps that open. The global loading overlay covers the wait. */}
            {transactionsTable}
          </div>
        </div>
      )}
      <RecurringTransactionEditor
        open={recurringEditor.open}
        mode="create"
        onOpenChange={recurringEditor.setOpen}
        budgetId={selectedBudget?.ID || 0}
        accounts={accounts.filter((a) => !a.Archived)}
        categories={categories}
        initialValues={recurringEditor.initialValues}
        onSubmit={recurringEditor.handleSubmit}
        isSubmitting={recurringEditor.isSubmitting}
      />
    </TooltipProvider>
  );
}
