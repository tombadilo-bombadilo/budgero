import { Trans, useLingui } from '@lingui/react/macro';
import {
  tooltipBase,
  tooltipHtml,
  useChartPalette,
  type TooltipRow,
} from '@shared/lib/charts/echarts-chrome';
import { formatDate as format } from '@shared/lib/date-format';
import { Checkbox } from '@shared/ui/checkbox';
import { EChart } from '@shared/ui/echart';
import { Label } from '@shared/ui/label';
import { parseISO } from 'date-fns';
import type { EChartsCoreOption } from 'echarts/core';
import { memo, useMemo } from 'react';
import type { SpendingChartProps } from './types';

export const SpendingChart = memo(function SpendingChart({
  cumulativeData,
  maxValue,
  shouldShowBudgetPace,
  globalLocalizer,
  includeScheduledTransactions = true,
  onToggleScheduledTransactions,
  includeRecurrentTransactions = true,
  onToggleRecurrentTransactions,
}: SpendingChartProps) {
  const { t } = useLingui();

  const palette = useChartPalette();

  const option = useMemo<EChartsCoreOption>(() => {
    const { chrome } = palette;
    const cumulativeColor = palette.series[0];
    const paceColor = palette.series[1];
    const paceState = (isOverPace: boolean) =>
      isOverPace
        ? { color: palette.flow.negative, name: t`Over pace` }
        : { color: palette.flow.positive, name: t`Under pace` };

    return {
      animation: false,
      grid: { left: 8, right: 8, top: 8, bottom: 4, containLabel: true },
      xAxis: {
        type: 'category' as const,
        data: cumulativeData.map((datum) => format(parseISO(datum.date), 'd')),
        boundaryGap: false,
        axisLine: { lineStyle: { color: chrome.axisLine } },
        axisTick: { show: false },
        axisLabel: { color: chrome.axisText, fontSize: 11, hideOverlap: true },
      },
      yAxis: {
        type: 'value' as const,
        min: 0,
        max: maxValue,
        axisLine: { show: false },
        splitLine: { lineStyle: { color: chrome.grid, width: 1 } },
        axisLabel: {
          color: chrome.axisText,
          fontSize: 11,
          formatter: (value: number) => {
            if (value >= 1000) return `${(value / 1000).toFixed(0)}K`;
            return value.toFixed(0);
          },
        },
      },
      tooltip: {
        ...tooltipBase(chrome),
        // Narrow container — render the tooltip into <body> so it isn't clipped.
        appendToBody: true,
        trigger: 'axis' as const,
        axisPointer: { type: 'line' as const, lineStyle: { color: chrome.axisLine } },
        formatter: (params: unknown) => {
          const items = params as { dataIndex: number }[];
          const datum = cumulativeData[items[0]?.dataIndex ?? 0];
          if (!datum) return '';
          const rows: TooltipRow[] = [
            {
              color: cumulativeColor,
              name: t`Cumulative`,
              value: globalLocalizer.format(datum.cumulative),
            },
          ];
          if (shouldShowBudgetPace) {
            rows.push({
              color: paceColor,
              name: t`Budget Pace`,
              value: globalLocalizer.format(datum.budgetPace),
            });
            const state = paceState(datum.isOverPace);
            rows.push({
              color: state.color,
              name: state.name,
              value: globalLocalizer.format(Math.abs(datum.budgetPace - datum.cumulative)),
            });
          }
          rows.push({
            color: chrome.inkPrimary,
            name: t`Daily`,
            value: globalLocalizer.format(datum.value),
          });
          return tooltipHtml(format(parseISO(datum.date), 'MMM d'), rows);
        },
      },
      series: [
        {
          name: t`Cumulative Spending`,
          type: 'line' as const,
          data: cumulativeData.map((datum) => datum.cumulative),
          lineStyle: { color: cumulativeColor, width: 2 },
          itemStyle: { color: cumulativeColor, borderColor: chrome.surface, borderWidth: 2 },
          symbol: 'none',
          areaStyle: { color: cumulativeColor, opacity: 0.1 },
        },
        ...(shouldShowBudgetPace
          ? [
              {
                name: t`Budget Pace`,
                type: 'line' as const,
                data: cumulativeData.map((datum) => datum.budgetPace),
                lineStyle: { color: paceColor, width: 2, opacity: 0.7, type: [5, 5] },
                itemStyle: { color: paceColor, borderColor: chrome.surface, borderWidth: 2 },
                symbol: 'none',
              },
            ]
          : []),
      ],
    };
  }, [cumulativeData, maxValue, shouldShowBudgetPace, globalLocalizer, palette, t]);

  return (
    <section className="overflow-hidden rounded-xl border border-border/60 bg-card p-3">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground">
          <Trans>Spending Pattern</Trans>
        </h3>
        {(onToggleScheduledTransactions || onToggleRecurrentTransactions) && (
          <div className="flex flex-wrap items-center gap-3">
            {onToggleScheduledTransactions && (
              <Label className="flex cursor-pointer items-center gap-1.5 text-xs font-normal text-muted-foreground">
                <Checkbox
                  checked={includeScheduledTransactions}
                  onCheckedChange={(checked) => onToggleScheduledTransactions(checked === true)}
                />
                <Trans>Include Scheduled transactions</Trans>
              </Label>
            )}
            {onToggleRecurrentTransactions && (
              <Label className="flex cursor-pointer items-center gap-1.5 text-xs font-normal text-muted-foreground">
                <Checkbox
                  checked={includeRecurrentTransactions}
                  onCheckedChange={(checked) => onToggleRecurrentTransactions(checked === true)}
                />
                <Trans>Include Recurrent transactions</Trans>
              </Label>
            )}
          </div>
        )}
      </div>
      {cumulativeData.length > 0 ? (
        <EChart option={option} ariaLabel="Spending pattern chart" className="h-32 w-full" />
      ) : (
        <div className="flex h-32 items-center justify-center text-sm text-muted-foreground">
          <Trans>No spending data</Trans>
        </div>
      )}
    </section>
  );
});
