import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useUiStore } from '@shared/store/useUiStore';

import { extractDateKey, formatDateISO } from '@shared/lib/date-utils';
import { List, ArrowUpRight, ArrowDownRight } from 'lucide-react';
import { TooltipProvider } from '@shared/ui/tooltip';
import { TransactionsTable } from '@features/transactions';
import { useAllTransactionsDetailed } from '@entities/transaction/api/useTransactions';
import {
  useProjectedTransactions,
  useRecurringOccurrences,
} from '@entities/recurring/api/useRecurringTransactions';
import { useCategories } from '@entities/category/api/useCategories';
import { useAccounts } from '@entities/account/api/useAccounts';
import { RecurringTransactionEditor } from '@features/recurring/ui/RecurringTransactionEditor';
import { useFormatMaskedAmount } from '@shared/lib/privacy/useMaskedLocalizer';
import { asMilli, toDecimal } from '@shared/lib/currency/milli';
import { CenteredLoader } from '@shared/ui/CenteredLoader';
import { AccountDateRangeControls } from './components/AccountDateRangeControls';
import { MobileRegisterSummary } from './components/MobileRegisterSummary';
import { FlowStat } from './components/FlowStat';
import { useAccountDateRange } from './hooks/useAccountDateRange';
import { useJumpToTransaction } from './hooks/useJumpToTransaction';
import { useRecurringEditorFromTransaction } from './hooks/useRecurringEditorFromTransaction';
import { useTransactionStatsCallbacks } from './hooks/useTransactionStatsCallbacks';
import { mergeProjectedTransactions } from './hooks/projected-register';

export default function AllTransactionsPage() {
  const { t } = useLingui();
  const [searchParams] = useSearchParams();
  const initialUncategorized = searchParams.get('filter') === 'uncategorized';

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
  } = useAccountDateRange({ defaultAllTime: initialUncategorized });

  const { selectedBudget } = useUiStore();
  const budgetId = selectedBudget?.ID || 0;
  const formatDecimalAmount = useFormatMaskedAmount();
  // Stats below are integer milliunit sums; convert at this display boundary.
  const formatAmount = (m: number) => formatDecimalAmount(toDecimal(asMilli(m)));

  const { data, isLoading: isTransactionsLoading } = useAllTransactionsDetailed(budgetId);
  const allTransactionsData = useMemo(() => data ?? [], [data]);

  // Fetch categories for semantic search
  const { data: categories = [] } = useCategories(budgetId);
  const { data: accounts = [] } = useAccounts(budgetId);

  const registerRange = useMemo(() => {
    const from = dateRange?.from ? formatDateISO(dateRange.from) : undefined;
    const toSource = dateRange?.to ?? dateRange?.from;
    return { from, to: toSource ? formatDateISO(toSource) : undefined };
  }, [dateRange]);

  // Posted occurrences link a real transaction back to its recurring series.
  const { data: postedOccurrences = [] } = useRecurringOccurrences(budgetId, {
    status: ['ready'],
  });

  // Scheduled occurrences projected into the register, with inline mark
  // ready / skip actions. They follow the selected range, matching AccountPage.
  const projectedOptions = useMemo(
    () => ({
      fromDate: registerRange.from,
      toDate: registerRange.to,
    }),
    [registerRange]
  );
  const { data: projectedTransactions = [] } = useProjectedTransactions(budgetId, projectedOptions);

  const recurringIdByTransactionId = useMemo(() => {
    const map = new Map<number, number>();
    for (const occurrence of postedOccurrences) {
      if (occurrence.transactionId != null) {
        map.set(occurrence.transactionId, occurrence.recurringTransactionId);
      }
    }
    return map;
  }, [postedOccurrences]);

  const recurringEditor = useRecurringEditorFromTransaction({
    budgetId,
  });

  const transactionsData = useMemo(() => {
    const filteredReal =
      !dateRange?.from || !dateRange?.to
        ? allTransactionsData
        : (() => {
            // Compare YYYY-MM-DD keys as strings — parsing t.Date with new Date()
            // anchors it to UTC and excludes range-edge days west of UTC.
            const fromKey = formatDateISO(dateRange.from);
            const toKey = formatDateISO(dateRange.to);

            return allTransactionsData.filter((t) => {
              const dayKey = extractDateKey(t.Date);
              return dayKey >= fromKey && dayKey <= toKey;
            });
          })();

    const merged = mergeProjectedTransactions(
      filteredReal,
      allTransactionsData,
      projectedTransactions
    );
    if (!recurringIdByTransactionId.size) return merged;
    return merged.map((row) => {
      const recurringId = row.IsProjected ? undefined : recurringIdByTransactionId.get(row.ID);
      return recurringId === undefined ? row : { ...row, RecurringTransactionID: recurringId };
    });
  }, [allTransactionsData, dateRange, projectedTransactions, recurringIdByTransactionId]);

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

  return (
    <TooltipProvider>
      <div className="flex-1 bg-muted/30 sm:bg-background">
        {/* Mobile Header */}
        <div className="md:hidden px-3 py-3 space-y-3">
          <div className="flex items-center gap-2">
            <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10">
              <List className="size-4" />
            </div>
            <h1 className="flex-1 text-base font-semibold">
              <Trans>All Transactions</Trans>
            </h1>
            {mobilePageStats && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {t`Page ${mobilePageStats.pageNumber + 1}/${mobilePageStats.totalPages}`}
              </span>
            )}
          </div>
          <MobileRegisterSummary
            inflow={formatAmount(transactionStats.totalInflow)}
            outflow={formatAmount(transactionStats.totalOutflow)}
            dateRange={dateRange}
            periodLabel={periodLabel}
            open={isMobileDatePickerOpen}
            onOpenChange={setIsMobileDatePickerOpen}
            onDateRangeChange={handleDateRangeChange}
          />
        </div>

        {/* Desktop Header */}
        <div className="hidden md:block px-6 pt-4 pb-3 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10">
                <List className="size-5" />
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">
                  <Trans>All Transactions</Trans>
                </h1>
                <p className="text-xs text-muted-foreground">
                  <Trans>{transactionStats.recentCount} transactions across all accounts</Trans>
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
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

          <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 tabular-nums">
              <FlowStat
                icon={ArrowUpRight}
                label={t`Inflow`}
                value={formatAmount(transactionStats.totalInflow)}
                color="success"
                tooltip={t`Total inflow from ${transactionStats.recentCount} transactions`}
              />

              <div className="h-8 w-px bg-border/60" />

              <FlowStat
                icon={ArrowDownRight}
                label={t`Outflow`}
                value={formatAmount(transactionStats.totalOutflow)}
                color="destructive"
                tooltip={t`Total outflow from ${transactionStats.recentCount} transactions`}
              />
            </div>
          </section>
        </div>

        {/* Transactions Section */}
        <div className="flex-1 md:px-6 space-y-6">
          {/* Keep the table mounted while a transfer saves: it hosts the add dialog,
              and Quick Add keeps that open. The global loading overlay covers the wait. */}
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
            hideDesktopActionsRow
            initialShowOnlyUncategorized={initialUncategorized}
          />
        </div>
      </div>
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
