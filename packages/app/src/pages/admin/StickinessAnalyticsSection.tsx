import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import type { EChartsCoreOption } from 'echarts/core';
import { EChart } from '@shared/ui/echart';
import { tooltipHtml, useChartPalette } from '@shared/lib/charts/echarts-chrome';
import { Activity, Users } from 'lucide-react';
import { useAdminApi } from '@features/admin/api/useAdminApi';
import type {
  StickinessAnalytics,
  CohortRetentionCell,
  AnalyticsGranularity,
} from '@features/admin/model/admin-dashboard';
import { IconChip } from './components/admin-ui';
import { dateInputToISO } from './admin-analytics.utils';
import { useAnalyticsQuery } from './useAnalyticsQuery';
import { adminAxes, areaFill } from './admin-chart-style';

/** Format ratio in [0,1] as a percentage with one decimal. */
function pct(r: number): string {
  return `${(r * 100).toFixed(1)}%`;
}

/**
 * Map a retention ratio in [0, 1] to a Tailwind background class.
 * Cool→warm gradient that mirrors classic retention heatmaps; pure CSS so
 * we don't have to ship a colour scale dep just for this surface.
 */
function retentionShade(r: number, hasData: boolean): string {
  if (!hasData) return 'bg-muted/30 text-muted-foreground';
  if (r >= 0.8) return 'bg-emerald-600 text-white';
  if (r >= 0.6) return 'bg-emerald-500 text-white';
  if (r >= 0.4) return 'bg-emerald-400 text-emerald-950';
  if (r >= 0.25) return 'bg-amber-300 text-amber-950';
  if (r >= 0.1) return 'bg-amber-200 text-amber-950';
  if (r > 0) return 'bg-rose-200 text-rose-950';
  return 'bg-muted/40 text-muted-foreground';
}

/**
 * Pick the day-N columns to show in the heatmap. Up to 14 columns total —
 * dense in the first two weeks where retention drop-offs cluster, sparse
 * thereafter so the matrix stays readable when MaxDayN is 90.
 */
function pickDayColumns(maxDayN: number): number[] {
  const cols: number[] = [];
  const dense = [0, 1, 2, 3, 4, 5, 6, 7, 14];
  for (const n of dense) {
    if (n <= maxDayN) cols.push(n);
  }
  for (const n of [21, 30, 45, 60, 90]) {
    if (n <= maxDayN && !cols.includes(n)) cols.push(n);
  }
  return cols;
}

interface RetentionLookup {
  /** lookup[`${cohort}|${day_n}`] = cell. */
  byKey: Map<string, CohortRetentionCell>;
}

function indexCells(cells: CohortRetentionCell[]): RetentionLookup {
  const byKey = new Map<string, CohortRetentionCell>();
  for (const c of cells) byKey.set(`${c.cohort}|${c.day_n}`, c);
  return { byKey };
}

export default function StickinessAnalyticsSection() {
  const { t } = useLingui();

  const adminApi = useAdminApi();

  const [cohort, setCohort] = useState<AnalyticsGranularity>('weekly');
  const [maxDayN, setMaxDayN] = useState<number>(30);

  // Default range: last 90 days, weekly cohorts. After mount the user re-runs
  // the query via the Refresh button (which reads the live state).
  const { from, setFrom, to, setTo, data, loading, fetchData } = useAnalyticsQuery<
    StickinessAnalytics,
    [AnalyticsGranularity, number]
  >({
    defaultDaysBack: 90,
    errorMessage: t`Failed to load stickiness analytics`,
    initialArgs: ['weekly', 30],
    fetcher: (f, t, g, n) =>
      adminApi.getStickinessAnalytics(dateInputToISO(f), dateInputToISO(t), g, n),
  });

  const dayColumns = useMemo(() => pickDayColumns(maxDayN), [maxDayN]);
  const lookup = useMemo(() => indexCells(data?.cohorts.cells ?? []), [data]);

  const series = useMemo(() => data?.series ?? [], [data]);
  const current = data?.current;

  const palette = useChartPalette();

  const stickinessOption = useMemo<EChartsCoreOption>(() => {
    const { chrome } = palette;
    const lineColor = palette.series[0];
    const base = adminAxes(
      palette,
      series.map((p) => p.day),
      (v: number) => `${v.toFixed(0)}%`
    );
    return {
      ...base,
      tooltip: {
        ...base.tooltip,
        formatter: (params: unknown) => {
          const items = params as { dataIndex: number }[];
          const point = series[items[0]?.dataIndex ?? 0];
          if (!point) return '';
          return tooltipHtml(`Day ${point.day}`, [
            { color: lineColor, name: t`DAU/MAU`, value: pct(point.stickiness) },
          ]);
        },
      },
      series: [
        {
          name: t`DAU/MAU`,
          type: 'line',
          data: series.map((p) => p.stickiness * 100),
          lineStyle: { color: lineColor, width: 2 },
          itemStyle: { color: lineColor, borderColor: chrome.surface, borderWidth: 2 },
          symbol: 'circle',
          symbolSize: 8,
          showSymbol: false,
          smooth: 0.25,
          areaStyle: { color: areaFill(lineColor) },
        },
      ],
    };
  }, [series, palette, t]);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <IconChip icon={Activity} tone="violet" />
          <div className="space-y-0.5">
            <CardTitle className="text-base">
              <Trans>Stickiness & retention</Trans>
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              <Trans>Daily vs monthly active users, and how sign-up cohorts keep coming back</Trans>
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Controls */}
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
          <div className="space-y-1.5">
            <Label htmlFor="stickiness-from">
              <Trans>From</Trans>
            </Label>
            <Input
              id="stickiness-from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="stickiness-to">
              <Trans>To</Trans>
            </Label>
            <Input
              id="stickiness-to"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label>
              <Trans>Cohort bucket</Trans>
            </Label>
            <Select value={cohort} onValueChange={(v) => setCohort(v as AnalyticsGranularity)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">
                  <Trans>Daily</Trans>
                </SelectItem>
                <SelectItem value="weekly">
                  <Trans>Weekly</Trans>
                </SelectItem>
                <SelectItem value="monthly">
                  <Trans>Monthly</Trans>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="stickiness-maxn">
              <Trans>Day-N window</Trans>
            </Label>
            <Select value={String(maxDayN)} onValueChange={(v) => setMaxDayN(Number(v))}>
              <SelectTrigger id="stickiness-maxn">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="14">
                  <Trans>14 days</Trans>
                </SelectItem>
                <SelectItem value="30">
                  <Trans>30 days</Trans>
                </SelectItem>
                <SelectItem value="60">
                  <Trans>60 days</Trans>
                </SelectItem>
                <SelectItem value="90">
                  <Trans>90 days</Trans>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button onClick={() => void fetchData(from, to, cohort, maxDayN)} disabled={loading}>
            {loading ? t`Loading…` : t`Refresh`}
          </Button>
        </div>

        {/* Headline DAU/MAU + sparkline */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="min-w-0 rounded-xl border p-4 lg:col-span-1">
            <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
              <Users className="h-4 w-4" aria-hidden="true" />
              <Trans>Current DAU/MAU</Trans>
            </div>
            <div>
              <div className="text-4xl font-semibold tabular-nums">
                {current ? pct(current.stickiness) : '—'}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {current
                  ? t`${current.dau.toLocaleString()} active today / ${current.mau.toLocaleString()} active in last 30 days`
                  : t`No data yet`}
              </p>
              <div className="mt-3 text-xs text-muted-foreground space-y-0.5">
                <p>
                  <Trans>&lt;10% — low engagement</Trans>
                </p>
                <p>
                  <Trans>10–20% — typical SaaS</Trans>
                </p>
                <p>
                  <Trans>20–50% — strong</Trans>
                </p>
                <p>
                  <Trans>50%+ — exceptional</Trans>
                </p>
              </div>
            </div>
          </div>
          <div className="min-w-0 rounded-xl border p-4 lg:col-span-2">
            <h3 className="mb-2 text-xs text-muted-foreground">
              <Trans>Stickiness over time</Trans>
            </h3>
            <div>
              {series.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <Trans>No activity in the selected window.</Trans>
                </p>
              ) : (
                <EChart
                  option={stickinessOption}
                  className="h-[180px]"
                  ariaLabel="DAU/MAU stickiness over time"
                />
              )}
            </div>
          </div>
        </div>

        {/* Cohort retention heatmap */}
        <div className="min-w-0 rounded-xl border p-4">
          <h3 className="text-sm font-medium mb-2">
            <Trans>Cohort retention</Trans>
          </h3>
          <p className="text-xs text-muted-foreground mb-3">
            <Trans>
              Each row is a signup cohort. Cells show the % of that cohort active on day N after
              signup. Look for cliffs (every cohort drops at the same day) and cross-cohort drift
              (recent cohorts retaining better or worse than older ones). Daily cohorts are noisy at
              low signup volume — switch to weekly if rows look jagged.
            </Trans>
          </p>
          {(data?.cohorts.cohorts.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">
              <Trans>No cohorts in the selected window.</Trans>
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr>
                    <th className="text-left p-2 font-medium sticky left-0 bg-background">
                      <Trans>Cohort</Trans>
                    </th>
                    <th className="text-right p-2 font-medium">
                      <Trans>Size</Trans>
                    </th>
                    {dayColumns.map((n) => (
                      <th key={n} className="text-center p-2 font-medium tabular-nums">
                        D{n}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(data?.cohorts.cohorts ?? []).map((c) => (
                    <tr key={c.cohort} className="border-t border-border/50">
                      <td className="p-2 font-mono sticky left-0 bg-background">{c.cohort}</td>
                      <td className="p-2 text-right tabular-nums text-muted-foreground">
                        {c.size}
                      </td>
                      {dayColumns.map((n) => {
                        const cell = lookup.byKey.get(`${c.cohort}|${n}`);
                        const r = cell?.retention ?? 0;
                        return (
                          <td
                            key={n}
                            className={`p-2 text-center font-medium tabular-nums ${retentionShade(
                              r,
                              !!cell
                            )}`}
                            title={
                              cell
                                ? t`${cell.active}/${cell.cohort_size} active on day ${n}`
                                : t`No data`
                            }
                          >
                            {cell ? pct(r) : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
