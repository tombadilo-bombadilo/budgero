import { Trans, useLingui } from '@lingui/react/macro';
/**
 * Net Worth Card Component
 *
 * Displays net worth summary with area chart.
 */

import { useMemo, type ReactNode } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import { EChart } from '@shared/ui/echart';
import { tooltipBase, tooltipHtml, useChartPalette } from '@shared/lib/charts/echarts-chrome';
import { ArrowDownRight, ArrowUpRight, TrendingUp, TrendingDown } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { parseISO } from 'date-fns';
import { trendTextClass } from '@shared/lib/amount-color';
import { asMilli, fromDecimal, toDecimal } from '@shared/lib/currency/milli';
import { getWrittenDateLocaleTag } from '@shared/lib/date-format';
import { FlowStat } from './FlowStat';

interface NetWorthDataPoint {
  date: string;
  netWorth: number;
  totalAssets: number;
  totalLiabilities: number;
}

interface NetWorthCardProps {
  /** Integer milliunits. */
  netWorth: number;
  /** Integer milliunits. */
  netWorthChange: number;
  /** Integer milliunits. */
  totalAssets?: number;
  /** Integer milliunits (positive magnitude). */
  totalLiabilities?: number;
  periodLabel: string;
  /** Period selector control rendered inside the card footer strip. */
  periodSlot?: ReactNode;
  /** Amounts in integer milliunits (converted to decimal at the chart mapping below). */
  chartData: NetWorthDataPoint[];
  /** Milli-in currency formatter. */
  formatCurrency: (milli: number) => string;
}

export function NetWorthCard({
  netWorth,
  netWorthChange,
  totalAssets,
  totalLiabilities,
  periodLabel,
  periodSlot,
  chartData,
  formatCurrency,
}: NetWorthCardProps) {
  const { t } = useLingui();

  const changePercent =
    netWorth - netWorthChange !== 0 ? (netWorthChange / (netWorth - netWorthChange)) * 100 : 0;

  const palette = useChartPalette();

  const option = useMemo<EChartsCoreOption>(() => {
    const { chrome } = palette;
    const color = palette.series[0];
    // Chart values are decimal currency units; stored points are milliunits.
    const points = chartData.map((point) => ({
      date: point.date,
      value: toDecimal(asMilli(point.netWorth)),
    }));
    return {
      grid: { left: 8, right: 16, top: 16, bottom: 4, containLabel: true },
      xAxis: {
        type: 'category' as const,
        data: points.map((point) => {
          const date = parseISO(point.date);
          return `${date.getMonth() + 1}/${date.getDate()}`;
        }),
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
          const point = points[items[0]?.dataIndex ?? 0];
          if (!point) return '';
          const title = parseISO(point.date).toLocaleDateString(getWrittenDateLocaleTag(), {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
          });
          // Plotted values are decimal; formatCurrency is milli-in.
          return tooltipHtml(title, [
            { color, name: t`Net Worth`, value: formatCurrency(fromDecimal(point.value)) },
          ]);
        },
      },
      series: [
        {
          name: t`Net Worth`,
          type: 'line' as const,
          data: points.map((point) => point.value),
          lineStyle: { color, width: 2 },
          itemStyle: { color, borderColor: chrome.surface, borderWidth: 2 },
          symbol: 'circle',
          symbolSize: 8,
          showSymbol: points.length <= 30,
          areaStyle: { color, opacity: 0.1 },
        },
      ],
    };
  }, [chartData, formatCurrency, palette, t]);

  return (
    <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
      {/* Top summary strip — mirrors the transaction header summary card */}
      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5 px-3 py-2.5 tabular-nums sm:flex sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-3 sm:px-4 sm:py-3">
        <div className="col-span-2 sm:col-span-1">
          <p className="text-[0.6875rem] text-muted-foreground sm:text-xs">
            <Trans>Net Worth</Trans>
          </p>
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <p className="text-lg font-bold tracking-tight text-foreground sm:text-2xl">
              {formatCurrency(netWorth)}
            </p>
            <span
              className={cn(
                'inline-flex items-center gap-1 text-xs font-medium',
                trendTextClass(netWorthChange)
              )}
            >
              {netWorthChange >= 0 ? (
                <TrendingUp className="size-3.5 shrink-0" />
              ) : (
                <TrendingDown className="size-3.5 shrink-0" />
              )}
              {formatCurrency(Math.abs(netWorthChange))} ({changePercent.toFixed(1)}%)
            </span>
          </div>
        </div>

        {totalAssets !== undefined && totalLiabilities !== undefined && (
          <>
            <div className="hidden h-8 w-px bg-border/60 sm:block" />
            <FlowStat
              icon={ArrowUpRight}
              label={t`Assets`}
              value={formatCurrency(totalAssets)}
              color="success"
              size="sm"
            />
            <div className="text-right [&_div]:justify-end sm:text-left sm:[&_div]:justify-start">
              <FlowStat
                icon={ArrowDownRight}
                label={t`Liabilities`}
                value={formatCurrency(totalLiabilities)}
                color="destructive"
                size="sm"
              />
            </div>
          </>
        )}
      </div>

      {/* Net Worth Chart */}
      <div className="border-t border-border/50 px-2 py-2 sm:px-3 sm:py-3">
        <div className="h-32 w-full sm:h-44">
          <EChart option={option} className="h-full w-full" ariaLabel="Net worth performance" />
        </div>
      </div>

      {/* Period selector strip */}
      {periodSlot && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 bg-muted/20 px-3 py-1.5 sm:px-4">
          {periodSlot}
          <span className="text-xs text-muted-foreground">
            <Trans>{periodLabel} change</Trans>
          </span>
        </div>
      )}
    </section>
  );
}
