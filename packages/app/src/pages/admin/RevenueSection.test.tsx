import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RevenueReport } from '@features/admin/model/admin-dashboard';
import RevenueSection from './RevenueSection';
import { percentChange, presetRange, ratePct } from './revenue.utils';

const mock = vi.hoisted(() => ({
  get: vi.fn(),
  sync: vi.fn(),
  options: new Map<string, unknown>(),
}));
vi.mock('@features/admin/api/useAdminApi', () => {
  const api = {
    getRevenue: (...args: unknown[]) => mock.get(...args),
    syncRevenue: () => mock.sync(),
  };
  return { useAdminApi: () => api };
});
vi.mock('@shared/ui/echart', () => ({
  EChart: ({ ariaLabel, option }: { ariaLabel: string; option: unknown }) => {
    mock.options.set(ariaLabel, option);
    return <div role="img" aria-label={ariaLabel} />;
  },
}));

const report = (granularity: RevenueReport['granularity']): RevenueReport => ({
  from: '2026-01-01',
  to: '2026-02-28',
  granularity,
  currency: 'USD',
  kpis: {
    mrr_cents: 5700,
    prev_mrr_cents: 3800,
    active_subs: 16,
    prev_active_subs: 16,
    net_cents: 73800,
    prev_net_cents: null,
    signups: 250,
    paid: 21,
    trial_to_paid_pct: 8.4,
    churned: 1,
    churn_pct: 6.25,
    prev_churn_pct: null,
  },
  buckets: [
    {
      start: '2026-01-01',
      end: '2026-01-31',
      gross_cents: 4000,
      refund_cents: 0,
      net_cents: 4000,
      tax_cents: 300,
      payments: 2,
      new_subs: 2,
      cancellations: 0,
      churned: 0,
      churn_pct: 0,
      mrr_cents: 3800,
      active_yearly: 1,
      active_monthly: 1,
    },
    {
      start: '2026-02-01',
      end: '2026-02-28',
      gross_cents: 400,
      refund_cents: 400,
      net_cents: 0,
      tax_cents: 0,
      payments: 1,
      new_subs: 0,
      cancellations: 1,
      churned: 1,
      churn_pct: 50,
      mrr_cents: 5700,
      active_yearly: 1,
      active_monthly: 0,
    },
  ],
  cohorts: [
    { start: '2026-01-01', signups: 10, paid: 2, paid_within_30: 1 },
    { start: '2026-02-01', signups: 0, paid: 0, paid_within_30: 0 },
  ],
  sources: [{ provider: 'lemonsqueezy', payments: 3, subscriptions: 2 }],
});

describe('revenue section', () => {
  it('shows KPIs and charts, refetches on grouping and range changes', async () => {
    mock.get.mockReset().mockResolvedValue(report('month'));
    render(<RevenueSection />);

    await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(1));
    expect(mock.get.mock.calls[0]?.[2]).toBe('month');
    const mrr = await screen.findByTestId('kpi-mrr');
    expect(within(mrr).getByText('$57')).toBeInTheDocument();
    expect(within(mrr).getByText('▲ 50% vs previous')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('kpi-revenue')).getByText('no earlier data')
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('kpi-trial')).getByText('21 of 250 sign-ups')
    ).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Revenue per period' })).toBeInTheDocument();

    const revenue = mock.options.get('Revenue per period') as { series: { data: number[] }[] };
    expect(revenue.series[0]?.data).toEqual([4000, 0]);
    const subs = mock.options.get('Active subscriptions over time') as {
      series: { data: number[] }[];
    };
    expect(subs.series.map((s) => s.data)).toEqual([
      [1, 1],
      [1, 0],
    ]);
    const cohorts = mock.options.get('Trial to paid by sign-up period') as {
      series: { data: number[] }[];
    };
    expect(cohorts.series[0]?.data).toEqual([20, 0]);

    mock.get.mockResolvedValue(report('week'));
    await userEvent.click(screen.getByRole('button', { name: 'Week' }));
    await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(2));
    expect(mock.get.mock.calls[1]?.[2]).toBe('week');

    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(3));
    expect(mock.get.mock.calls[2]?.[0]).toBe('2025-09-01');
  });

  it('syncs on demand and reloads', async () => {
    mock.get.mockReset().mockResolvedValue(report('month'));
    mock.sync.mockReset().mockResolvedValue({
      providers: [{ provider: 'lemonsqueezy', payments: 3, subscriptions: 2 }],
    });
    render(<RevenueSection />);
    await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('button', { name: 'Update now' }));
    await waitFor(() => expect(mock.sync).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(2));
  });
});

describe('revenue utils', () => {
  it('computes presets, changes and rates', () => {
    const today = new Date(Date.UTC(2026, 11, 4));
    expect(presetRange(3, today)).toEqual({ from: '2026-10-01', to: '2026-12-04' });
    expect(presetRange(12, today)).toEqual({ from: '2026-01-01', to: '2026-12-04' });
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(1, null)).toBeNull();
    expect(percentChange(0, 0)).toBe(0);
    expect(ratePct(1, 3)).toBe(33.3);
    expect(ratePct(1, 0)).toBe(0);
  });
});
