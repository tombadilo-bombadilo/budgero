/**
 * One net worth everywhere: the Accounts page headline, its daily chart, its
 * monthly chart and the Wealth report read the same real budget here. A card
 * or loan with a positive balance (paid too much) is money you own.
 */
import { resolve } from 'node:path';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { EChartsCoreOption } from 'echarts/core';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// The integration test needs the Node database adapter; production uses the browser entry.
// eslint-disable-next-line no-restricted-imports
import { asMilli, NodeSqlJsAdapter, ServiceManager, type Services } from '@budgero/core';
import { useUiStore } from '@shared/store/useUiStore';
import { useAnalyticsData } from '@pages/analytics/useAnalyticsData';
import { WealthReport } from '@pages/analytics/reports/WealthReport';
import AccountsPage from './AccountsPage';

const mocks = vi.hoisted(() => ({
  runtime: { services: (): unknown => null },
  charts: new Map<string, unknown>(),
  futureAdjustments: {},
  // 1 EUR was 1.50 USD at the end of November; today's stored rate is 1.25.
  monthEnd: {
    rates: new Map([['EUR', new Map([['2026-11', 1.5]])]]),
    isLoading: false,
  },
  daily: {
    rates: new Map([['EUR', { dates: ['2026-11-10', '2026-12-01'], rates: [1.5, 1.25] }]]),
    isLoading: false,
  },
}));

vi.mock('@shared/runtime/runtime-provider', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRuntime: () => mocks.runtime,
  useActiveSpaceId: () => 'space-1',
}));
vi.mock('@entities/currency/api/useMonthEndRates', () => ({
  useMonthEndRates: () => mocks.monthEnd,
  useDailyRates: () => mocks.daily,
}));
vi.mock('@shared/ui/echart', () => ({
  EChart: ({ option, ariaLabel }: { option: unknown; ariaLabel: string }) => {
    mocks.charts.set(ariaLabel, option);
    return null;
  },
}));
// No future-dated rows in these budgets, so nothing to back out.
vi.mock('./hooks/useFutureBalanceAdjustments', () => ({
  useFutureBalanceAdjustments: () => mocks.futureAdjustments,
}));
vi.mock('@features/account-management/ui/AddAccountDialog', () => ({
  AddAccountDialog: () => null,
}));
vi.mock('@features/account-management/ui/DevSeedAccountsButton', () => ({
  DevSeedAccountsButton: () => null,
}));
vi.mock('@features/account-management/ui/DevSeedTransactionsButton', () => ({
  DevSeedTransactionsButton: () => null,
}));
vi.mock('@features/account-management/ui/DevSimulateRateMoveButton', () => ({
  DevSimulateRateMoveButton: () => null,
}));

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

type Row = { name: string; type: string; opening: number; currency?: string };
type ChartOption = EChartsCoreOption & {
  xAxis: { data: string[] };
  series: { name: string; data: number[] }[];
  tooltip: { formatter: (params: { dataIndex: number }[]) => string };
};

const OPENED = '2026-11-10';
const MONTHS = ['2026-11', '2026-12'];
const FILTERS = {
  startDate: '2026-11-01',
  endDate: '2026-12-31',
  accountIds: [],
  categoryIds: [],
  payees: [],
  labelIds: [],
};
const everyday: Row = { name: 'Everyday', type: 'Checking', opening: 1000 };

let services: Services;

async function openBudget(rows: Row[]): Promise<{ budgetId: number; ids: number[] }> {
  const budgetId = await services.budgets.createBudget({
    name: 'Net worth',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '$1,096.56',
    create_default_categories: true,
  });
  for (const date of [OPENED, '2026-12-27']) {
    await services.currency.saveRate('EUR', 'USD', 1.25, date, budgetId);
  }
  const ids: number[] = [];
  for (const row of rows) {
    const account = await services.accounts.createAccount(
      row.name,
      budgetId,
      row.type,
      row.currency ?? 'USD',
      asMilli(row.opening * 1000),
      undefined,
      undefined,
      'Opening',
      OPENED
    );
    ids.push(account.ID);
  }
  useUiStore.getState().setSelectedBudget(services.budgets.getBudget(budgetId));
  return { budgetId, ids };
}

function renderInApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

const chart = (label: string) => mocks.charts.get(label) as ChartOption | undefined;
const hover = (label: string, dataIndex: number) =>
  new DOMParser().parseFromString(chart(label)!.tooltip.formatter([{ dataIndex }]), 'text/html')
    .body.textContent;
/** Height of each stacked bar: assets above zero, debt below. */
const barSums = (label: string) => {
  const { series, xAxis } = chart(label)!;
  return xAxis.data.map((_, index) => series.reduce((sum, bars) => sum + bars.data[index], 0));
};
const valueBeside = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

const DAILY = 'Net worth performance';
const MONTHLY = 'Asset and liability history';

/** Everything the Accounts page says about net worth. */
async function readAccountsPage() {
  renderInApp(<AccountsPage />);
  await screen.findByText('Everyday');
  await waitFor(() => expect(chart(DAILY)?.series[0].data.length).toBeGreaterThan(0));
  const headline = screen.getByText('Net Worth').parentElement!.textContent;
  const daily = chart(DAILY)!;
  fireEvent.click(screen.getByRole('button', { name: 'Totals' }));
  const totals = [valueBeside('Total Assets'), screen.queryByText('Total Liabilities')];
  const liabilities = totals[1] ? valueBeside('Total Liabilities') : '$0.00';
  const assetRows = screen.getByText('Total Assets').parentElement!.parentElement!.textContent;
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  await waitFor(() => expect(chart(MONTHLY)?.xAxis.data).toHaveLength(2));
  return {
    headline,
    assets: totals[0],
    liabilities,
    assetRows,
    dailyDates: daily.xAxis.data,
    daily: daily.series[0].data,
    monthly: barSums(MONTHLY),
  };
}

function Wealth() {
  const data = useAnalyticsData(FILTERS);
  return <WealthReport data={data} months={MONTHS} accountIds={[]} />;
}

/** Net worth per month of the Wealth report, and of its "By Type" view. */
async function readWealthReport() {
  cleanup();
  mocks.charts.clear();
  renderInApp(<Wealth />);
  await waitFor(() => expect(chart('Wealth over time')).toBeDefined());
  const report = chart('Wealth over time')!.series.find((line) => line.name === 'Net worth')!.data;
  fireEvent.click(screen.getByRole('button', { name: 'By Type' }));
  await waitFor(() => expect(chart(MONTHLY)?.xAxis.data).toHaveLength(2));
  return { report, byType: barSums(MONTHLY), byTypeCurrent: valueBeside('Current Net Worth') };
}

describe('net worth with cards and loans on either side of zero', () => {
  beforeAll(async () => {
    const manager = new ServiceManager();
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(resolve(process.cwd(), '../core'));
    try {
      await manager.initialize(await NodeSqlJsAdapter.create());
    } finally {
      cwd.mockRestore();
    }
    services = manager.getServices();
    mocks.runtime.services = () => services;
  }, 60_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 27, 12));
    mocks.charts.clear();
  });
  afterEach(() => {
    cleanup();
    act(() => useUiStore.getState().setSelectedBudget(null));
    vi.useRealTimers();
  });

  const card = (opening: number, name = 'Card'): Row => ({ name, type: 'Credit', opening });
  const loan = (opening: number): Row => ({ name: 'Car', type: 'Loan', opening });

  it.each([
    {
      title: 'a card overpaid by 50',
      rows: [everyday, card(50)],
      netWorth: '$1,050.00',
      assets: '$1,050.00',
      liabilities: '$0.00',
      months: [1050, 1050],
    },
    {
      title: 'a card with 50 owed (control)',
      rows: [everyday, card(-50)],
      netWorth: '$950.00',
      assets: '$1,000.00',
      liabilities: '$50.00',
      months: [950, 950],
    },
    {
      title: 'a card overpaid by 50 beside a loan of 1,000',
      rows: [everyday, card(50), loan(-1000)],
      netWorth: '$50.00',
      assets: '$1,050.00',
      liabilities: '$1,000.00',
      months: [50, 50],
    },
    {
      title: 'one card overpaid by 50, another with 200 owed',
      rows: [everyday, card(50), card(-200, 'Second card')],
      netWorth: '$850.00',
      assets: '$1,050.00',
      liabilities: '$200.00',
      months: [850, 850],
    },
    {
      title: 'a loan overpaid by 50',
      rows: [everyday, loan(50)],
      netWorth: '$1,050.00',
      assets: '$1,050.00',
      liabilities: '$0.00',
      months: [1050, 1050],
    },
    {
      // 40 EUR: 60 USD at the November rate, 50 USD today.
      title: 'a euro card overpaid by 40 EUR',
      rows: [everyday, { ...card(40), currency: 'EUR' }],
      netWorth: '$1,050.00',
      assets: '$1,050.00',
      liabilities: '$0.00',
      months: [1060, 1050],
    },
    {
      title: 'a euro card with 40 EUR owed (control)',
      rows: [everyday, { ...card(-40), currency: 'EUR' }],
      netWorth: '$950.00',
      assets: '$1,000.00',
      liabilities: '$50.00',
      months: [940, 950],
    },
  ])('$title', async ({ rows, netWorth, assets, liabilities, months }) => {
    await openBudget(rows);
    const page = await readAccountsPage();
    expect(page.headline).toContain(`Net Worth${netWorth}`);
    expect([page.assets, page.liabilities]).toEqual([assets, liabilities]);
    expect(page.daily.at(-1)).toBe(months[1]);
    expect(page.daily[page.dailyDates.indexOf('11/30')]).toBe(months[0]);
    expect(page.monthly).toEqual(months);

    const wealth = await readWealthReport();
    expect(wealth.report).toEqual(months);
    expect(wealth.byType).toEqual(months);
    expect(wealth.byTypeCurrent).toBe(netWorth);
  });

  it('lists the credit among the assets, so the rows add up to the total', async () => {
    await openBudget([everyday, card(50), card(-200, 'Second card')]);
    const page = await readAccountsPage();
    expect(page.assetRows).toBe('Total Assets$1,050.00Cash$1,000.00Credit Cards$50.00');
  });

  it('follows a card that crosses zero inside the period', async () => {
    const { budgetId, ids } = await openBudget([everyday, card(-50)]);
    const category = services.categories
      .getAllCategories(budgetId)
      .find((c) => c.Name !== 'Transfers')!;
    // 50 owed until 19 December, 50 in credit from the 20th.
    await services.transactions.addTransaction(
      asMilli(100_000),
      asMilli(0),
      ids[1],
      category.ID,
      budgetId,
      '2026-12-20',
      'Paid too much',
      ''
    );

    const page = await readAccountsPage();
    const onDay = (day: string) => page.daily[page.dailyDates.indexOf(day)];
    expect([onDay('12/19'), onDay('12/20'), onDay('12/27')]).toEqual([950, 1050, 1050]);
    // 100 more than at the start of the period, from 950: 10.5%.
    expect(page.headline).toBe('Net Worth$1,050.00$100.00 (10.5%)');
    expect(page.monthly).toEqual([950, 1050]);
    // What is owed on cards fell from 50 to 50 below zero.
    expect(screen.getByRole('button', { name: /Credit Cards/ })).toHaveTextContent('-200.0%');

    const wealth = await readWealthReport();
    expect(wealth.report).toEqual([950, 1050]);
    expect(wealth.byType).toEqual([950, 1050]);
  });

  it('tells a credit from a debt in the account list and on hover', async () => {
    await openBudget([everyday, card(50), card(-50, 'Second card')]);
    await readAccountsPage();
    const row = (name: string) => within(screen.getByText(name).closest('a')!);
    expect(row('Card').getByText('+$50.00')).toBeInTheDocument();
    expect(row('Second card').getByText('$50.00')).toBeInTheDocument();
    expect(hover(DAILY, 0)).toContain('$1,000.00');

    cleanup();
    mocks.charts.clear();
    await openBudget([everyday, card(50)]);
    await readAccountsPage();
    expect(hover(DAILY, 0)).toContain('$1,050.00');
    expect(hover(MONTHLY, 1)).toContain('+$50.00Credit');
  });
});
