import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import { DollarSign, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent, CardHeader, CardTitle } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { EChart } from '@shared/ui/echart';
import { cn } from '@shared/lib/utils';
import { formatRelativeToNow } from '@shared/lib/date-format';
import {
  BAR_MAX_WIDTH,
  BAR_RADIUS_TOP,
  tooltipHtml,
  useChartPalette,
} from '@shared/lib/charts/echarts-chrome';
import { useAdminApi } from '@features/admin/api/useAdminApi';
import type { RevenueGranularity, RevenueReport } from '@features/admin/model/admin-dashboard';
import { adminAxes, areaFill, sparklineOption } from './admin-chart-style';
import {
  REVENUE_PRESETS,
  type RevenuePreset,
  bucketLabel,
  formatUsd,
  percentChange,
  presetRange,
  ratePct,
} from './revenue.utils';

type Tone = 'up' | 'down' | 'flat';

function DeltaPill({ change, invert = false }: { change: number | null; invert?: boolean }) {
  if (change === null || !Number.isFinite(change)) {
    return (
      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
        <Trans>no earlier data</Trans>
      </span>
    );
  }
  const raw: Tone = change > 0.5 ? 'up' : change < -0.5 ? 'down' : 'flat';
  const good = invert ? raw === 'down' : raw === 'up';
  const bad = invert ? raw === 'up' : raw === 'down';
  const arrow = raw === 'up' ? '▲' : raw === 'down' ? '▼' : '■';
  const value = `${arrow} ${Math.abs(change).toFixed(0)}%`;
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums',
        good && 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
        bad && 'bg-red-500/15 text-red-700 dark:text-red-400',
        !good && !bad && 'bg-muted text-muted-foreground'
      )}
    >
      <Trans>{value} vs previous</Trans>
    </span>
  );
}

interface Kpi {
  id: string;
  label: string;
  value: string;
  note?: string;
  change: number | null;
  invert?: boolean;
  spark: number[];
}

/** SaaS admin only: revenue, MRR, subscriptions, churn and trial-to-paid. */
export default function RevenueSection() {
  const { t, i18n } = useLingui();
  const locale = i18n.locale || 'en';
  const adminApi = useAdminApi();
  const palette = useChartPalette();

  const [preset, setPreset] = useState<RevenuePreset | null>(12);
  const [range, setRange] = useState(() => presetRange(12));
  const [granularity, setGranularity] = useState<RevenueGranularity>('month');
  const [data, setData] = useState<RevenueReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const report = await adminApi.getRevenue(range.from, range.to, granularity);
      if (id === requestId.current) setData(report);
    } catch (err) {
      console.error('Failed to load revenue', err);
      toast.error(t`Failed to load revenue`);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [adminApi, range.from, range.to, granularity, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const syncNow = async () => {
    setSyncing(true);
    try {
      const res = await adminApi.syncRevenue();
      const failed = res.providers.filter((p) => p.error);
      if (failed.length > 0) {
        const names = failed.map((p) => p.provider).join(', ');
        toast.warning(
          t`Some providers could not be read: ${names}. They are tried again next hour.`
        );
      } else {
        toast.success(t`Payment history updated`);
      }
      await load();
    } catch (err) {
      console.error('Revenue sync failed', err);
      toast.error(t`Could not update the payment history`);
    } finally {
      setSyncing(false);
    }
  };

  const choosePreset = (p: RevenuePreset) => {
    setPreset(p);
    setRange(presetRange(p));
  };
  const setDate = (key: 'from' | 'to', value: string) => {
    if (!value) return;
    setPreset(null);
    setRange((r) => {
      const next = { ...r, [key]: value };
      return next.from > next.to ? { from: next.to, to: next.from } : next;
    });
  };

  const buckets = useMemo(() => data?.buckets ?? [], [data]);
  const cohorts = useMemo(() => data?.cohorts ?? [], [data]);
  const labels = useMemo(
    () => buckets.map((b) => bucketLabel(b.start, data?.granularity ?? 'month', locale)),
    [buckets, data?.granularity, locale]
  );
  const usd = useCallback((cents: number, dp = 0) => formatUsd(cents, locale, dp), [locale]);
  const periodTitle = useCallback(
    (i: number) => {
      const b = buckets[i];
      if (!b) return '';
      if (data?.granularity === 'week') return t`Week of ${labels[i]}`;
      return labels[i];
    },
    [buckets, data?.granularity, labels, t]
  );

  const kpis = useMemo<Kpi[]>(() => {
    if (!data) return [];
    const k = data.kpis;
    return [
      {
        id: 'mrr',
        label: t`MRR`,
        value: usd(k.mrr_cents),
        change: percentChange(k.mrr_cents, k.prev_mrr_cents),
        spark: buckets.map((b) => b.mrr_cents),
      },
      {
        id: 'active',
        label: t`Active subscriptions`,
        value: String(k.active_subs),
        change: percentChange(k.active_subs, k.prev_active_subs),
        spark: buckets.map((b) => b.active_yearly + b.active_monthly),
      },
      {
        id: 'revenue',
        label: t`Revenue in range`,
        value: usd(k.net_cents),
        note: t`after refunds`,
        change: percentChange(k.net_cents, k.prev_net_cents),
        spark: buckets.map((b) => b.net_cents),
      },
      {
        id: 'trial',
        label: t`Trial to paid`,
        value: k.trial_to_paid_pct === null ? '–' : `${k.trial_to_paid_pct.toFixed(1)}%`,
        note: t`${k.paid} of ${k.signups} sign-ups`,
        change: null,
        spark: cohorts.map((c) => ratePct(c.paid, c.signups)),
      },
      {
        id: 'churn',
        label: t`Churn`,
        value: k.churn_pct === null ? '–' : `${k.churn_pct.toFixed(1)}%`,
        note: t`${k.churned} cancelled`,
        change:
          k.churn_pct === null || k.prev_churn_pct === null
            ? null
            : percentChange(k.churn_pct, k.prev_churn_pct),
        invert: true,
        spark: buckets.map((b) => b.churn_pct ?? 0),
      },
    ];
  }, [data, buckets, cohorts, usd, t]);

  const s = palette.series;
  const revenueOption = useMemo<EChartsCoreOption>(() => {
    const base = adminAxes(palette, labels, (v) => usd(v));
    return {
      ...base,
      tooltip: {
        ...base.tooltip,
        formatter: (params: unknown) => {
          const i = (params as { dataIndex: number }[])[0]?.dataIndex ?? 0;
          const b = buckets[i];
          if (!b) return '';
          return tooltipHtml(periodTitle(i), [
            { color: s[0], name: t`Revenue after refunds`, value: usd(b.net_cents, 2) },
            { color: 'transparent', name: t`Charged`, value: usd(b.gross_cents, 2) },
            { color: 'transparent', name: t`Refunded`, value: usd(b.refund_cents, 2) },
            { color: 'transparent', name: t`Tax included`, value: usd(b.tax_cents, 2) },
            { color: 'transparent', name: t`Payments`, value: String(b.payments) },
          ]);
        },
      },
      series: [
        {
          name: t`Revenue`,
          type: 'bar',
          data: buckets.map((b) => b.net_cents),
          barMaxWidth: BAR_MAX_WIDTH + 4,
          itemStyle: { color: s[0], borderRadius: BAR_RADIUS_TOP },
        },
      ],
    };
  }, [palette, labels, buckets, usd, periodTitle, s, t]);

  const mrrOption = useMemo<EChartsCoreOption>(() => {
    const base = adminAxes(palette, labels, (v) => usd(v));
    return {
      ...base,
      grid: { ...base.grid, right: 56 },
      tooltip: {
        ...base.tooltip,
        formatter: (params: unknown) => {
          const i = (params as { dataIndex: number }[])[0]?.dataIndex ?? 0;
          const b = buckets[i];
          return b
            ? tooltipHtml(periodTitle(i), [
                { color: s[0], name: t`MRR`, value: usd(b.mrr_cents, 2) },
              ])
            : '';
        },
      },
      series: [
        {
          name: t`MRR`,
          type: 'line',
          data: buckets.map((b) => Math.round(b.mrr_cents)),
          smooth: 0.25,
          symbol: 'circle',
          symbolSize: 8,
          showSymbol: false,
          lineStyle: { width: 2, color: s[0] },
          itemStyle: { color: s[0], borderColor: palette.chrome.surface, borderWidth: 2 },
          areaStyle: { color: areaFill(s[0]) },
          endLabel: {
            show: true,
            color: palette.chrome.inkPrimary,
            fontSize: 12,
            fontWeight: 600,
            formatter: (p: { value: number }) => usd(p.value),
          },
        },
      ],
    };
  }, [palette, labels, buckets, usd, periodTitle, s, t]);

  const subsOption = useMemo<EChartsCoreOption>(() => {
    const base = adminAxes(palette, labels);
    return {
      ...base,
      yAxis: { ...base.yAxis, minInterval: 1 },
      tooltip: {
        ...base.tooltip,
        formatter: (params: unknown) => {
          const i = (params as { dataIndex: number }[])[0]?.dataIndex ?? 0;
          const b = buckets[i];
          if (!b) return '';
          return tooltipHtml(periodTitle(i), [
            { color: s[0], name: t`Yearly`, value: String(b.active_yearly) },
            { color: s[1], name: t`Monthly`, value: String(b.active_monthly) },
            {
              color: 'transparent',
              name: t`Total`,
              value: String(b.active_yearly + b.active_monthly),
            },
          ]);
        },
      },
      series: [
        {
          name: t`Yearly`,
          type: 'bar',
          stack: 'subs',
          data: buckets.map((b) => b.active_yearly),
          barMaxWidth: BAR_MAX_WIDTH + 4,
          itemStyle: { color: s[0], borderColor: palette.chrome.surface, borderWidth: 1 },
        },
        {
          name: t`Monthly`,
          type: 'bar',
          stack: 'subs',
          data: buckets.map((b) => b.active_monthly),
          barMaxWidth: BAR_MAX_WIDTH + 4,
          itemStyle: {
            color: s[1],
            borderRadius: BAR_RADIUS_TOP,
            borderColor: palette.chrome.surface,
            borderWidth: 1,
          },
        },
      ],
    };
  }, [palette, labels, buckets, periodTitle, s, t]);

  const flowOption = useMemo<EChartsCoreOption>(() => {
    const base = adminAxes(palette, labels);
    return {
      ...base,
      yAxis: { ...base.yAxis, minInterval: 1 },
      tooltip: {
        ...base.tooltip,
        formatter: (params: unknown) => {
          const i = (params as { dataIndex: number }[])[0]?.dataIndex ?? 0;
          const b = buckets[i];
          if (!b) return '';
          const churn = b.churn_pct === null ? '–' : `${b.churn_pct.toFixed(1)}%`;
          return tooltipHtml(periodTitle(i), [
            { color: s[0], name: t`New subscriptions`, value: String(b.new_subs) },
            { color: s[1], name: t`Cancelled`, value: String(b.cancellations) },
            { color: 'transparent', name: t`Ended (access ran out)`, value: String(b.churned) },
            { color: 'transparent', name: t`Churn`, value: churn },
          ]);
        },
      },
      series: [
        {
          name: t`New subscriptions`,
          type: 'bar',
          data: buckets.map((b) => b.new_subs),
          barMaxWidth: 14,
          barGap: '20%',
          itemStyle: { color: s[0], borderRadius: BAR_RADIUS_TOP },
        },
        {
          name: t`Cancelled`,
          type: 'bar',
          data: buckets.map((b) => b.cancellations),
          barMaxWidth: 14,
          itemStyle: { color: s[1], borderRadius: BAR_RADIUS_TOP },
        },
      ],
    };
  }, [palette, labels, buckets, periodTitle, s, t]);

  const cohortLabels = useMemo(
    () => cohorts.map((c) => bucketLabel(c.start, data?.granularity ?? 'month', locale)),
    [cohorts, data?.granularity, locale]
  );
  const cohortOption = useMemo<EChartsCoreOption>(() => {
    const base = adminAxes(palette, cohortLabels, (v) => `${v}%`);
    return {
      ...base,
      tooltip: {
        ...base.tooltip,
        formatter: (params: unknown) => {
          const i = (params as { dataIndex: number }[])[0]?.dataIndex ?? 0;
          const c = cohorts[i];
          if (!c) return '';
          return tooltipHtml(t`Signed up ${cohortLabels[i]}`, [
            { color: 'transparent', name: t`Sign-ups`, value: String(c.signups) },
            {
              color: s[0],
              name: t`Paid so far`,
              value: `${c.paid} (${ratePct(c.paid, c.signups)}%)`,
            },
            {
              color: s[2],
              name: t`Paid within 30 days`,
              value: `${c.paid_within_30} (${ratePct(c.paid_within_30, c.signups)}%)`,
            },
          ]);
        },
      },
      series: [
        {
          name: t`Paid so far`,
          type: 'bar',
          data: cohorts.map((c) => ratePct(c.paid, c.signups)),
          barMaxWidth: 14,
          barGap: '20%',
          itemStyle: { color: s[0], borderRadius: BAR_RADIUS_TOP },
        },
        {
          name: t`Paid within 30 days`,
          type: 'bar',
          data: cohorts.map((c) => ratePct(c.paid_within_30, c.signups)),
          barMaxWidth: 14,
          itemStyle: { color: s[2], borderRadius: BAR_RADIUS_TOP },
        },
      ],
    };
  }, [palette, cohortLabels, cohorts, s, t]);

  const sparkOptions = useMemo(
    () => kpis.map((k) => sparklineOption(palette, k.spark)),
    [kpis, palette]
  );

  const legend = (items: { color: string; label: string }[]) => (
    <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
      {items.map((it) => (
        <span key={it.label} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: it.color }} />
          {it.label}
        </span>
      ))}
    </div>
  );

  const presetLabel = (p: RevenuePreset) => (p === 0 ? t`All` : t`${p}M`);
  const granularities: { value: RevenueGranularity; label: string }[] = [
    { value: 'day', label: t`Day` },
    { value: 'week', label: t`Week` },
    { value: 'month', label: t`Month` },
  ];
  const segBtn = (active: boolean) =>
    cn(
      'px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
    );
  const hasData = buckets.length > 0;
  const sources = data?.sources ?? [];
  const lastSync = data?.last_sync_at
    ? formatRelativeToNow(Date.parse(data.last_sync_at), { addSuffix: true })
    : null;

  return (
    <Card>
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2">
            <Trans>
              <DollarSign className="h-5 w-5 text-emerald-500" />
              Revenue
            </Trans>
          </CardTitle>
          <Button variant="outline" size="sm" onClick={() => void syncNow()} disabled={syncing}>
            <RefreshCw className={cn('mr-2 h-4 w-4', syncing && 'animate-spin')} />
            {syncing ? t`Updating…` : t`Update now`}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div
            className="inline-flex overflow-hidden rounded-md border"
            role="group"
            aria-label={t`Range`}
          >
            {REVENUE_PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={preset === p}
                className={segBtn(preset === p)}
                onClick={() => choosePreset(p)}
              >
                {presetLabel(p)}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              id="revenue-from"
              type="date"
              aria-label={t`From`}
              className="h-9 w-[150px]"
              value={range.from}
              onChange={(e) => setDate('from', e.target.value)}
            />
            <span className="text-muted-foreground">–</span>
            <Input
              id="revenue-to"
              type="date"
              aria-label={t`To`}
              className="h-9 w-[150px]"
              value={range.to}
              onChange={(e) => setDate('to', e.target.value)}
            />
          </div>
          <div
            className="inline-flex overflow-hidden rounded-md border"
            role="group"
            aria-label={t`Group by`}
          >
            {granularities.map((g) => (
              <button
                key={g.value}
                type="button"
                aria-pressed={granularity === g.value}
                className={segBtn(granularity === g.value)}
                onClick={() => setGranularity(g.value)}
              >
                {g.label}
              </button>
            ))}
          </div>
          {loading && (
            <span className="text-xs text-muted-foreground">
              <Trans>Loading…</Trans>
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {kpis.length > 0 && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {kpis.map((k, i) => (
              <div
                key={k.id}
                className="min-w-0 space-y-1.5 rounded-xl border p-4"
                data-testid={`kpi-${k.id}`}
              >
                <div className="text-xs text-muted-foreground">{k.label}</div>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-2xl font-semibold tabular-nums">{k.value}</span>
                  {k.note && <span className="text-xs text-muted-foreground">{k.note}</span>}
                </div>
                {k.id !== 'trial' && <DeltaPill change={k.change} invert={k.invert} />}
                {k.spark.length > 1 && (
                  <EChart
                    option={sparkOptions[i]}
                    className="h-9 w-full"
                    ariaLabel={t`${k.label} trend`}
                  />
                )}
              </div>
            ))}
          </div>
        )}

        {!hasData && !loading && (
          <p className="text-sm text-muted-foreground">
            <Trans>No payment history yet. It fills within an hour of the server starting.</Trans>
          </p>
        )}

        {hasData && (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="min-w-0 space-y-2 rounded-xl border p-4">
              <h3 className="text-sm font-semibold">
                <Trans>Revenue</Trans>
              </h3>
              <p className="text-xs text-muted-foreground">
                <Trans>Charged per period after refunds, tax included</Trans>
              </p>
              <EChart
                option={revenueOption}
                className="h-64 w-full"
                ariaLabel={t`Revenue per period`}
              />
            </div>
            <div className="min-w-0 space-y-2 rounded-xl border p-4">
              <h3 className="text-sm font-semibold">
                <Trans>MRR</Trans>
              </h3>
              <p className="text-xs text-muted-foreground">
                <Trans>Monthly plans plus yearly plans ÷ 12, at the end of each period</Trans>
              </p>
              <EChart option={mrrOption} className="h-64 w-full" ariaLabel={t`MRR over time`} />
            </div>
            <div className="min-w-0 space-y-2 rounded-xl border p-4">
              <h3 className="text-sm font-semibold">
                <Trans>Active subscriptions</Trans>
              </h3>
              {legend([
                { color: s[0], label: t`Yearly` },
                { color: s[1], label: t`Monthly` },
              ])}
              <EChart
                option={subsOption}
                className="h-60 w-full"
                ariaLabel={t`Active subscriptions over time`}
              />
            </div>
            <div className="min-w-0 space-y-2 rounded-xl border p-4">
              <h3 className="text-sm font-semibold">
                <Trans>New and cancelled subscriptions</Trans>
              </h3>
              {legend([
                { color: s[0], label: t`New` },
                { color: s[1], label: t`Cancelled` },
              ])}
              <EChart
                option={flowOption}
                className="h-60 w-full"
                ariaLabel={t`New and cancelled subscriptions`}
              />
            </div>
            <div className="min-w-0 space-y-2 rounded-xl border p-4 lg:col-span-2">
              <h3 className="text-sm font-semibold">
                <Trans>Trial to paid, by sign-up period</Trans>
              </h3>
              {legend([
                { color: s[0], label: t`Paid so far` },
                { color: s[2], label: t`Paid within 30 days` },
              ])}
              <EChart
                option={cohortOption}
                className="h-60 w-full"
                ariaLabel={t`Trial to paid by sign-up period`}
              />
            </div>
          </div>
        )}

        {data && (
          <p className="text-xs text-muted-foreground">
            {sources.length > 0
              ? sources
                  .map(
                    (src) =>
                      t`${src.provider}: ${src.payments} payments, ${src.subscriptions} subscriptions`
                  )
                  .join(' · ')
              : t`No provider data yet.`}{' '}
            <Trans>Dates are UTC.</Trans>{' '}
            {lastSync && <Trans>Payment history updated {lastSync}.</Trans>}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
