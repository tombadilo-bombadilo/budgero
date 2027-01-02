import { Trans, useLingui } from '@lingui/react/macro';
import type { EChartsCoreOption } from 'echarts/core';
import { EChart } from '@shared/ui/echart';
import {
  useChartPalette,
  tooltipBase,
  tooltipHtml,
  type TooltipRow,
} from '@shared/lib/charts/echarts-chrome';
import { ChartEmptyState } from '@shared/ui/ChartEmptyState';
import { useSpendingByDates } from '@features/analytics/api/useAnalyticsQueries';
import { useActivityVisibilityOptions } from '@features/budget-planning/lib/useActivityVisibilityOptions';
import { useAllTransactionsAnalytics } from '@entities/transaction/api/queries';
import {
  useProjectedTransactions,
  useRecurringTemplates,
} from '@entities/recurring/api/useRecurringTransactions';
import { getTodayISO } from '@shared/lib/date-utils';
import { useUiStore } from '@shared/store/useUiStore';
import { useMemo } from 'react';
import { eachDayOfInterval, differenceInDays, subDays } from 'date-fns';
import { formatDate as format } from '@shared/lib/date-format';
import { asMilli, toDecimal } from '@shared/lib/currency/milli';

export function SpendingOverviewContent() {
  const { t } = useLingui();

  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const globalLocalizer = useUiStore((state) => state.globalLocalizer);
  const dateRange = useUiStore((state) => state.dateRange);
  const palette = useChartPalette();

  const budgetId = selectedBudget?.ID || 0;
  const fromDate = dateRange?.from ? format(dateRange.from, 'yyyy-MM-dd') : '';
  const toDate = dateRange?.to ? format(dateRange.to, 'yyyy-MM-dd') : '';
  const today = getTodayISO();

  const { includeScheduledTransactions, includeRecurrentTransactions } =
    useActivityVisibilityOptions();

  const { data: spendingData, isLoading: isLoadingSpending } = useSpendingByDates(
    fromDate,
    toDate,
    budgetId
  );

  const { data: allTransactions = [] } = useAllTransactionsAnalytics(budgetId);
  const { data: projectedTransactions = [] } = useProjectedTransactions(budgetId, {
    fromDate,
    toDate,
  });
  const { data: recurringTemplates = [] } = useRecurringTemplates(budgetId, true);

  const dailyDeltas = useMemo(() => {
    const deltas = new Map<string, number>();
    if (!fromDate || !toDate) return deltas;
    const add = (day: string, amount: number) => {
      if (!day || amount === 0) return;
      deltas.set(day, (deltas.get(day) ?? 0) + amount);
    };

    if (!includeScheduledTransactions) {
      for (const tx of allTransactions) {
        const day = String(tx.Date ?? '').slice(0, 10);
        if (day < fromDate || day > toDate || day <= today) continue;
        if (tx.TransferID || !tx.CategoryID) continue;
        add(day, -((tx.OutflowConverted ?? 0) - (tx.InflowConverted ?? 0)));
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
            add(day, (line.outflow ?? 0) - (line.inflow ?? 0));
          }
        } else if (tx.CategoryID && tx.Category !== 'Transfers') {
          add(day, (tx.OutflowConverted ?? 0) - (tx.InflowConverted ?? 0));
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

  const previousPeriodRange = useMemo(() => {
    if (!dateRange?.from || !dateRange?.to) return null;

    const daysDiff = differenceInDays(dateRange.to, dateRange.from) + 1;
    const previousFrom = subDays(dateRange.from, daysDiff);
    const previousTo = subDays(dateRange.from, 1);

    return {
      from: previousFrom,
      to: previousTo,
    };
  }, [dateRange]);

  const { data: previousSpendingData } = useSpendingByDates(
    previousPeriodRange?.from ? format(previousPeriodRange.from, 'yyyy-MM-dd') : '',
    previousPeriodRange?.to ? format(previousPeriodRange.to, 'yyyy-MM-dd') : '',
    budgetId
  );

  const formattedData = useMemo(() => {
    if ((!spendingData || spendingData.length === 0) && dailyDeltas.size === 0) {
      return [];
    }
    if (!dateRange?.from || !dateRange?.to) return [];

    const spendingMap = new Map<string, number>();
    (spendingData ?? []).forEach((item) => {
      spendingMap.set(item.Date, item.Spending);
    });
    for (const [day, delta] of dailyDeltas) {
      spendingMap.set(day, (spendingMap.get(day) ?? 0) + delta);
    }

    // Create a map of previous period spending data by date index
    const previousSpendingMap = new Map();
    if (previousSpendingData && previousPeriodRange) {
      const previousDates = eachDayOfInterval({
        start: previousPeriodRange.from,
        end: previousPeriodRange.to,
      });

      let previousCumulative = 0;
      previousDates.forEach((date, index) => {
        const dateStr = format(date, 'yyyy-MM-dd');
        const previousItem = previousSpendingData.find((item) => item.Date === dateStr);
        previousCumulative += previousItem?.Spending || 0;
        previousSpendingMap.set(index, previousCumulative);
      });
    }

    const allDates = eachDayOfInterval({
      start: dateRange.from,
      end: dateRange.to,
    });

    // Sums run in exact integer milliunits; chart data is decimal currency
    // units, converted at this mapping (axes/tooltips see currency values).
    let cumulativeAmount = 0;

    return allDates.map((date, index) => {
      const dateStr = format(date, 'yyyy-MM-dd');
      const dailySpending = spendingMap.get(dateStr) || 0;
      cumulativeAmount += dailySpending;

      // Get previous period cumulative amount for the same day index
      const previousAmount = previousSpendingMap.get(index) || 0;

      return {
        date: format(date, 'MMM d'),
        amount: toDecimal(asMilli(cumulativeAmount)),
        previousAmount: toDecimal(asMilli(previousAmount)),
        dailySpending: toDecimal(asMilli(dailySpending)),
      };
    });
  }, [spendingData, dailyDeltas, previousSpendingData, dateRange, previousPeriodRange]);

  const option = useMemo<EChartsCoreOption>(() => {
    const { chrome } = palette;
    const currentColor = palette.series[0];
    const previousColor = palette.series[1];
    const lastIndex = formattedData.length - 1;

    return {
      grid: { left: 8, right: 16, top: 16, bottom: 4, containLabel: true },
      xAxis: {
        type: 'category' as const,
        data: formattedData.map((datum) => datum.date),
        boundaryGap: false,
        axisLine: { lineStyle: { color: chrome.axisLine } },
        axisTick: { show: false },
        axisLabel: { color: chrome.axisText, fontSize: 11, hideOverlap: true },
      },
      yAxis: { type: 'value' as const, show: false },
      tooltip: {
        ...tooltipBase(chrome),
        trigger: 'axis' as const,
        axisPointer: { type: 'line' as const, lineStyle: { color: chrome.axisLine } },
        formatter: (params: unknown) => {
          const items = params as { dataIndex: number }[];
          const datum = formattedData[items[0]?.dataIndex ?? 0];
          if (!datum) return '';
          const rows: TooltipRow[] = [
            { color: currentColor, name: t`Current`, value: globalLocalizer.format(datum.amount) },
          ];
          if (datum.previousAmount > 0) {
            rows.push({
              color: previousColor,
              name: t`Previous`,
              value: globalLocalizer.format(datum.previousAmount),
            });
          }
          rows.push({
            color: chrome.inkPrimary,
            name: t`Daily`,
            value: globalLocalizer.format(datum.dailySpending),
          });
          return tooltipHtml(datum.date, rows);
        },
      },
      series: [
        // Previous period line - rendered first so it appears behind
        {
          name: t`Previous Period`,
          type: 'line' as const,
          data: formattedData.map((datum) => datum.previousAmount),
          lineStyle: { color: previousColor, width: 2, opacity: 0.5 },
          itemStyle: { color: previousColor, borderColor: chrome.surface, borderWidth: 2 },
          symbol: 'none',
          areaStyle: { color: previousColor, opacity: 0.05 },
        },
        {
          name: t`Current Period`,
          type: 'line' as const,
          data: formattedData.map((datum) => datum.amount),
          lineStyle: { color: currentColor, width: 2 },
          itemStyle: { color: currentColor, borderColor: chrome.surface, borderWidth: 2 },
          // Only show a dot on the last point
          symbol: 'circle',
          symbolSize: (_value: unknown, params: { dataIndex: number }) =>
            params.dataIndex === lastIndex ? 8 : 0,
          areaStyle: { color: currentColor, opacity: 0.1 },
          z: 3,
        },
      ],
    };
  }, [formattedData, palette, globalLocalizer, t]);

  if (isLoadingSpending) {
    return (
      <div className="flex items-center justify-center h-[300px]">
        <div className="text-muted-foreground">
          <Trans>Loading...</Trans>
        </div>
      </div>
    );
  }

  if (formattedData.length === 0) {
    // Nothing in this period or the one before: most likely nothing yet at all.
    return (
      <ChartEmptyState
        hint="No transactions found for the selected period"
        countAsEmptyScreen={(previousSpendingData?.length ?? 0) === 0}
      />
    );
  }

  return (
    <div className="h-[300px]">
      <EChart option={option} ariaLabel="Cumulative spending overview" className="h-[300px]" />
    </div>
  );
}
