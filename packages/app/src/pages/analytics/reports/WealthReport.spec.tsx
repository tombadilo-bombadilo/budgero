import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTO_TIME_ZONE, setTimeZonePreference } from '@shared/lib/date-preferences';
import { getTodayISO } from '@shared/lib/date-utils';
import { filterTransactions, monthKeysInRange, type AnalyticsTxn } from '../analytics-model';
import { DEFAULT_SELECTIONS, resolvePeriod, type AnalyticsSelections } from '../analytics-state';
import type { AnalyticsData } from '../useAnalyticsData';
import { WealthReport } from './WealthReport';

interface ChartOption {
  xAxis: { data: string[] };
  series: { name: string; data: (number | null)[] }[];
}
const chart = vi.hoisted(() => ({ option: null as unknown }));
vi.mock('@shared/ui/echart', () => ({
  EChart: ({ option }: { option: unknown }) => {
    chart.option = option;
    return null;
  },
}));
vi.mock('@pages/accounts/components/AssetLiabilityHistoryChart', () => ({
  AssetLiabilityHistoryChart: () => null,
}));
vi.mock('@entities/account/api/useMonthlyAssetHistory', () => ({
  useMonthlyAssetHistory: () => ({ data: [] }),
}));
vi.mock('@entities/currency/api/useMonthEndRates', () => {
  const result = { rates: new Map(), isLoading: false };
  return { useMonthEndRates: () => result };
});

let nextId = 1;
function txn(date: string, overrides: Partial<AnalyticsTxn>): AnalyticsTxn {
  return {
    id: nextId++,
    date,
    monthKey: date.slice(0, 7),
    accountId: 1,
    categoryId: 10,
    category: 'Groceries',
    groupName: 'Everyday',
    payee: '',
    labelId: null,
    label: '',
    labelColor: null,
    inflow: 0,
    outflow: 0,
    isTransfer: false,
    isIncome: false,
    ...overrides,
  };
}
const earned = (date: string, amount: number) =>
  txn(date, { inflow: amount * 1000, groupName: 'Income', isIncome: true });
const spent = (date: string, amount: number) => txn(date, { outflow: amount * 1000 });
/** An account's opening balance is booked as income on the day it was added. */
const opened = (date: string, amount: number, accountId = 1) =>
  txn(date, { accountId, inflow: amount * 1000, groupName: 'Income', isIncome: true });

/** The report as the page builds it: period and months from today's date. */
function renderReport(
  txns: AnalyticsTxn[],
  selections: Partial<AnalyticsSelections> = {},
  accountIds: number[] = []
) {
  const period = resolvePeriod({ ...DEFAULT_SELECTIONS, ...selections }, getTodayISO());
  const account = (id: number, name: string, onBudget: boolean) => ({
    id,
    name,
    type: 'Checking',
    onBudget,
    isLiability: false,
    currentBalance: txns
      .filter((row) => row.accountId === id)
      .reduce((sum, row) => sum + row.inflow - row.outflow, 0),
  });
  const data: AnalyticsData = {
    budgetId: 1,
    isLoading: false,
    allTxns: txns,
    txns: filterTransactions(txns, {
      ...period,
      accountIds: [],
      categoryIds: [],
      payees: [],
      labelIds: [],
    }),
    accounts: [account(1, 'Checking', true), account(2, 'Old house', false)],
    revaluations: [],
    budgetCurrency: 'USD',
    onBudgetAccountIds: new Set([1]),
    categories: [],
    categoryGroups: [],
    labels: [],
    payees: [],
  };
  render(
    <WealthReport
      data={data}
      months={monthKeysInRange(period.startDate, period.endDate)}
      accountIds={accountIds}
    />
  );
}

const runway = () => screen.getByText('Runway').parentElement;

describe('WealthReport runway', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    cleanup();
    setTimeZonePreference(AUTO_TIME_ZONE);
    vi.useRealTimers();
  });

  it('is not stretched by the months before the first transaction', () => {
    vi.setSystemTime(new Date(2026, 11, 31, 12));
    // 21,000 at the start, 3,000 a month since: 12,000 left, enough for 4 months.
    renderReport([
      opened('2026-10-01', 21_000),
      spent('2026-10-10', 3000),
      spent('2026-11-10', 3000),
      spent('2026-12-10', 3000),
      // An off-budget account with a longer history does not count.
      opened('2020-01-01', 200_000, 2),
    ]);
    expect(runway()).toHaveTextContent('4.0 mo');
    expect(runway()).toHaveTextContent('until Apr 27 if income stopped');
  });

  it('names the month the money runs out when that is years away', () => {
    vi.setSystemTime(new Date(2026, 11, 31, 12));
    // 1,000 a month and 60,000 left: five years.
    renderReport([
      opened('2026-10-01', 63_000),
      spent('2026-10-10', 1000),
      spent('2026-11-10', 1000),
      spent('2026-12-10', 1000),
    ]);
    expect(runway()).toHaveTextContent('until Dec 31 if income stopped');
  });

  it('gives no end date when the money lasts longer than ten years', () => {
    vi.setSystemTime(new Date(2026, 11, 31, 12));
    renderReport([
      opened('2026-10-01', 300_000),
      spent('2026-10-10', 1000),
      spent('2026-11-10', 1000),
    ]);
    expect(runway()).toHaveTextContent('10+ years');
    expect(runway()).not.toHaveTextContent('until');
  });

  it('is not stretched on the first day of a month', () => {
    vi.setSystemTime(new Date(2027, 0, 1, 12));
    renderReport(
      [
        opened('2026-09-01', 24_000),
        spent('2026-09-10', 3000),
        spent('2026-10-10', 3000),
        spent('2026-11-10', 3000),
        spent('2026-12-10', 3000),
      ],
      { period: '3m' }
    );
    expect(runway()).toHaveTextContent('4.0 mo');
  });

  it('averages every month of a past range', () => {
    vi.setSystemTime(new Date(2027, 2, 15, 12));
    // October to December: 0 + 3,000 + 1,500 over 3 months is 1,500; 9,000 left.
    renderReport(
      [opened('2026-09-01', 13_500), spent('2026-11-10', 3000), spent('2026-12-10', 1500)],
      { period: 'custom', customStart: '2026-10-01', customEnd: '2026-12-31' }
    );
    expect(runway()).toHaveTextContent('6.0 mo');
  });

  it("reads the month in progress in the user's time zone", () => {
    // 31 December in New York, 1 January in Auckland.
    vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
    const txns = [
      opened('2026-09-01', 19_500),
      spent('2026-10-10', 3000),
      spent('2026-11-10', 3000),
      spent('2026-12-10', 1500),
    ];
    // December is in progress: October and November, 3,000 a month, 12,000 left.
    setTimeZonePreference('America/New_York');
    renderReport(txns, { period: '3m' });
    expect(runway()).toHaveTextContent('4.0 mo');
    cleanup();
    // December is complete: 4,500 over November and December is 2,250 a month.
    setTimeZonePreference('Pacific/Auckland');
    renderReport(txns, { period: '3m' });
    expect(runway()).toHaveTextContent('5.3 mo');
  });
});

describe('WealthReport trend and forecast', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // The default period, "Last 12 months", is January to December 2026.
    vi.setSystemTime(new Date(2026, 11, 31, 12));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const page = () => document.body;
  const answer = () => screen.getByTestId('report-answer');
  const chartOption = () => chart.option as ChartOption;
  const line = (name: string) => chartOption().series.find((series) => series.name === name)?.data;
  const openForecast = () => fireEvent.click(screen.getByRole('button', { name: 'Forecast' }));

  it('sees no growth, trend or forecast in money that has not moved', () => {
    renderReport([opened('2026-10-01', 10_000)]);
    expect(answer()).toHaveTextContent(/held steady at \$10,000\.00 since October 2026/);
    expect(page()).not.toHaveTextContent(/grew|statistically|OLS/);
    expect(page()).toHaveTextContent(
      'Too little history for a trend or forecast: at least 4 months are needed, this period has 3.'
    );
    // The chart still covers the whole period.
    expect(line('Assets')).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 10_000, 10_000, 10_000]);
  });

  it('draws no forecast line when there is no forecast', () => {
    renderReport([opened('2026-10-01', 10_000)]);
    openForecast();
    expect(chartOption().xAxis.data).toHaveLength(12);
    expect(line('Net worth')).toHaveLength(12);
    expect(page()).not.toHaveTextContent('95% interval shaded');
  });

  it('says so for a short period of an older budget too', () => {
    renderReport([opened('2020-01-01', 10_000)], { period: '3m' });
    expect(page()).toHaveTextContent('at least 4 months are needed, this period has 3.');
    openForecast();
    expect(chartOption().xAxis.data).toHaveLength(3);
  });

  it('only states the net worth when this month is the first', () => {
    renderReport([opened('2026-12-05', 10_000)]);
    expect(answer()).toHaveTextContent(/^Your net worth is \$10,000\.00\.$/);
    expect(page()).toHaveTextContent('this period has 1.');
  });

  it('keeps every month of a period that is all history', () => {
    renderReport([opened('2025-06-01', 10_000)]);
    expect(answer()).toHaveTextContent(/held steady at \$10,000\.00 since January 2026/);
    expect(page()).toHaveTextContent('No statistically reliable trend yet (p = 1.000)');
    expect(page()).toHaveTextContent('OLS over 12 months');
    expect(page()).not.toHaveTextContent('Too little history');
    openForecast();
    expect(line('Forecast')?.slice(12)).toEqual([10_000, 10_000, 10_000, 10_000, 10_000, 10_000]);
  });

  it('fits a rise on its own months', () => {
    // 1,000 in May and 500 more each month: 4,500 in December, 5,000 in January.
    renderReport([
      opened('2026-05-01', 1000),
      ...['06', '07', '08', '09', '10', '11', '12'].map((month) => earned(`2026-${month}-10`, 500)),
    ]);
    expect(answer()).toHaveTextContent(/grew \$3,500\.00 since May 2026, to \$4,500\.00/);
    expect(page()).toHaveTextContent('since May 2026 — about $500.00/month.');
    expect(page()).toHaveTextContent('OLS over 8 months, slope $500.00/mo');
    openForecast();
    const forecast = line('Forecast')?.slice(12) ?? [];
    expect(forecast).toHaveLength(6);
    [5000, 5500, 6000, 6500, 7000, 7500].forEach((value, index) =>
      expect(forecast[index]).toBeCloseTo(value, 3)
    );
  });

  it('counts months at zero from the first transaction on', () => {
    // Month ends 0, 0, 3,000 and 6,000: the line through them rises 2,100 a month.
    renderReport([
      opened('2026-09-01', 1000),
      spent('2026-09-10', 1000),
      earned('2026-11-10', 3000),
      earned('2026-12-10', 3000),
    ]);
    expect(answer()).toHaveTextContent(/grew \$6,000\.00 since September 2026/);
    expect(page()).toHaveTextContent('OLS over 4 months, slope $2,100.00/mo');
  });

  it('counts a month at zero between others', () => {
    // Month ends 1,000, 0, 3,000 and 6,000: 1,800 a month.
    renderReport([
      opened('2026-09-01', 1000),
      spent('2026-10-10', 1000),
      earned('2026-11-10', 3000),
      earned('2026-12-10', 3000),
    ]);
    expect(answer()).toHaveTextContent(/grew \$5,000\.00 since September 2026/);
    expect(page()).toHaveTextContent('OLS over 4 months, slope $1,800.00/mo');
  });

  it('starts with the first month of the selected accounts', () => {
    renderReport([opened('2020-01-01', 5000), opened('2026-09-01', 2000, 2)], {}, [2]);
    expect(answer()).toHaveTextContent(/held steady at \$2,000\.00 since September 2026/);
    expect(page()).toHaveTextContent('OLS over 4 months, slope $0.00/mo');
  });

  it('does not count a new loan as debt that grew', () => {
    renderReport([txn('2026-10-01', { outflow: 5_000_000, groupName: 'Transfers' })]);
    expect(answer()).toHaveTextContent(/held steady at .*5,000\.00.* since October 2026/);
    expect(page()).not.toHaveTextContent(/grew|fell/);
  });
});
