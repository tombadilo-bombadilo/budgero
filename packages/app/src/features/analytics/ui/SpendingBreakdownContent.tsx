import { Trans, useLingui } from '@lingui/react/macro';
import {
  useSpendingByDatesByCategories,
  useSpendingByCategoriesInGroup,
} from '@features/analytics/api/useAnalyticsQueries';
import { useActivityVisibilityOptions } from '@features/budget-planning/lib/useActivityVisibilityOptions';
import { useAllTransactionsAnalytics } from '@entities/transaction/api/queries';
import { useCategories, useCategoryGroups } from '@entities/category/api/useCategories';
import {
  useProjectedTransactions,
  useRecurringTemplates,
} from '@entities/recurring/api/useRecurringTransactions';
import { getTodayISO } from '@shared/lib/date-utils';
import { useUiStore } from '@shared/store/useUiStore';
import { useMemo, useState } from 'react';
import { formatDate as format } from '@shared/lib/date-format';
import { Button } from '@shared/ui/button';
import { ArrowLeft } from 'lucide-react';
import { ChartEmptyState } from '@shared/ui/ChartEmptyState';
import { asMilli, toDecimal } from '@shared/lib/currency/milli';
import { SpendingDonutChart, SpendingDonutDatum } from './SpendingDonutChart';

interface BreakdownDatum extends SpendingDonutDatum {
  id: number;
}

export function SpendingBreakdownContent() {
  const { t } = useLingui();

  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const dateRange = useUiStore((state) => state.dateRange);

  const [selectedCategoryGroup, setSelectedCategoryGroup] = useState<{
    id: number;
    name: string;
  } | null>(null);

  const budgetId = selectedBudget?.ID || 0;
  const fromDate = dateRange?.from ? format(dateRange.from, 'yyyy-MM-dd') : '';
  const toDate = dateRange?.to ? format(dateRange.to, 'yyyy-MM-dd') : '';
  const today = getTodayISO();

  const { includeScheduledTransactions, includeRecurrentTransactions } =
    useActivityVisibilityOptions();

  const { data: breakdownData, isLoading: isLoadingBreakdown } = useSpendingByDatesByCategories(
    fromDate,
    toDate,
    budgetId
  );

  const { data: categoryData, isLoading: isLoadingCategories } = useSpendingByCategoriesInGroup(
    fromDate,
    toDate,
    budgetId,
    selectedCategoryGroup?.id || 0
  );

  const { data: allTransactions = [] } = useAllTransactionsAnalytics(budgetId);
  const { data: categories = [] } = useCategories(budgetId);
  const { data: categoryGroups = [] } = useCategoryGroups(budgetId);
  const { data: projectedTransactions = [] } = useProjectedTransactions(budgetId, {
    fromDate,
    toDate,
  });
  const { data: recurringTemplates = [] } = useRecurringTemplates(budgetId, true);

  // Delta in positive spending per category (subtract future scheduled when disabled,
  // add future projected recurring — including split lines — when enabled).
  const categoryDeltas = useMemo(() => {
    const deltas = new Map<number, number>();
    if (!fromDate || !toDate) return deltas;
    const add = (categoryId: number | null | undefined, amount: number) => {
      if (!categoryId || amount === 0) return;
      deltas.set(categoryId, (deltas.get(categoryId) ?? 0) + amount);
    };

    if (!includeScheduledTransactions) {
      for (const tx of allTransactions) {
        const day = String(tx.Date ?? '').slice(0, 10);
        if (day < fromDate || day > toDate || day <= today) continue;
        if (tx.TransferID || !tx.CategoryID) continue;
        add(tx.CategoryID, -((tx.OutflowConverted ?? 0) - (tx.InflowConverted ?? 0)));
      }
    }

    if (includeRecurrentTransactions) {
      const templatesById = new Map(recurringTemplates.map((tpl) => [tpl.id, tpl]));
      for (const tx of projectedTransactions) {
        const day = String(tx.Date ?? '').slice(0, 10);
        if (day < fromDate || day > toDate || day <= today) continue;
        if (tx.Category === 'Split') {
          const tpl = templatesById.get(tx.RecurringTransactionID);
          if (!tpl?.splits) continue;
          for (const line of tpl.splits) {
            if (line.transferAccountId != null || !line.categoryId) continue;
            add(line.categoryId, (line.outflow ?? 0) - (line.inflow ?? 0));
          }
        } else if (tx.CategoryID && tx.Category !== 'Transfers') {
          add(tx.CategoryID, (tx.OutflowConverted ?? 0) - (tx.InflowConverted ?? 0));
        }
      }
    }

    return deltas;
  }, [
    fromDate,
    toDate,
    today,
    includeScheduledTransactions,
    includeRecurrentTransactions,
    allTransactions,
    projectedTransactions,
    recurringTemplates,
  ]);

  // Aggregate data by category groups or individual categories.
  // Donut values are decimal currency units, converted from milliunits at
  // this mapping (SpendingDonutChart formats decimals).
  const aggregatedData = useMemo<BreakdownDatum[]>(() => {
    const categoriesById = new Map(categories.map((cat) => [cat.ID, cat]));
    const groupsById = new Map(categoryGroups.map((group) => [group.ID, group.Name]));

    if (selectedCategoryGroup && categoryData) {
      const totals = new Map<number, { name: string; value: number }>();
      for (const item of categoryData) {
        totals.set(item.CategoryID, { name: item.CategoryName, value: item.Spending });
      }
      for (const [categoryId, delta] of categoryDeltas) {
        const cat = categoriesById.get(categoryId);
        if (!cat || cat.CategoryGroupID !== selectedCategoryGroup.id) continue;
        const current = totals.get(categoryId) ?? { name: cat.Name, value: 0 };
        current.value += delta;
        totals.set(categoryId, current);
      }
      return Array.from(totals.entries())
        .filter(([, data]) => data.value > 0)
        .map(([id, data]) => ({ id, name: data.name, value: toDecimal(asMilli(data.value)) }))
        .sort((a, b) => b.value - a.value);
    }
    if (breakdownData) {
      const categoryTotals: Record<string, { value: number; id: number }> = {};

      breakdownData.forEach((item) => {
        const groupName = item.CategoryGroupName || t`Uncategorized`;
        if (!categoryTotals[groupName]) {
          categoryTotals[groupName] = { value: 0, id: item.CategoryGroupID };
        }
        categoryTotals[groupName].value += item.Spending;
      });

      for (const [categoryId, delta] of categoryDeltas) {
        const cat = categoriesById.get(categoryId);
        const groupId = cat?.CategoryGroupID ?? 0;
        const groupName = (groupId ? groupsById.get(groupId) : undefined) || t`Uncategorized`;
        if (!categoryTotals[groupName]) {
          categoryTotals[groupName] = { value: 0, id: groupId };
        }
        categoryTotals[groupName].value += delta;
      }

      return Object.entries(categoryTotals)
        .filter(([, data]) => data.value > 0)
        .map(([name, data]) => ({ name, value: toDecimal(asMilli(data.value)), id: data.id }))
        .sort((a, b) => b.value - a.value);
    }
    return [];
  }, [
    breakdownData,
    categoryData,
    selectedCategoryGroup,
    categoryDeltas,
    categories,
    categoryGroups,
    t,
  ]);

  const isLoading = isLoadingBreakdown || (selectedCategoryGroup && isLoadingCategories);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-[300px]">
        <div className="text-muted-foreground">
          <Trans>Loading...</Trans>
        </div>
      </div>
    );
  }

  if (aggregatedData.length === 0) {
    return (
      <ChartEmptyState
        hint="No transactions found for the selected period"
        countAsEmptyScreen={!selectedCategoryGroup}
      />
    );
  }

  return (
    <div className="space-y-3">
      {selectedCategoryGroup && (
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSelectedCategoryGroup(null)}
            className="h-8 px-2"
          >
            <Trans>
              <ArrowLeft className="h-4 w-4 mr-1" />
              Back
            </Trans>
          </Button>
          <span className="text-sm font-medium">{selectedCategoryGroup.name}</span>
        </div>
      )}

      <SpendingDonutChart
        data={aggregatedData}
        // Drill-down is only available at the top level; suppress clicks on the
        // leaf (individual-category) level.
        onSliceClick={
          selectedCategoryGroup
            ? undefined
            : (datum) => {
                if (datum.id) {
                  setSelectedCategoryGroup({ id: datum.id, name: datum.name });
                }
              }
        }
      />
    </div>
  );
}
