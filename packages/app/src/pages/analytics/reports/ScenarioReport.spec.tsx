import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTodayISO } from '@shared/lib/date-utils';
import { filterTransactions, monthKeysInRange, type AnalyticsTxn } from '../analytics-model';
import { DEFAULT_SELECTIONS, resolvePeriod } from '../analytics-state';
import type { AnalyticsData } from '../useAnalyticsData';
import { ScenarioReport } from './ScenarioReport';

vi.mock('@shared/ui/echart', () => ({ EChart: () => null }));
vi.mock('@shared/ui/slider', () => ({ Slider: () => null }));
vi.mock('../useScenarios', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useScenarios: () => ({ data: [] }),
  useSaveScenario: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteScenario: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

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
    payee: 'Shop',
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
const spent = (date: string, amount: number, accountId = 1) =>
  txn(date, { accountId, outflow: amount * 1000 });
const earned = (date: string, amount: number, payee = 'Employer', accountId = 1) =>
  txn(date, { accountId, payee, inflow: amount * 1000, groupName: 'Income', isIncome: true });
/** As core books it: income, with Budgero as the payee. */
const opened = (date: string, amount: number, accountId = 1) =>
  earned(date, amount, 'Budgero', accountId);

/** The report as the page builds it for "Last 12 months" (January to December). */
function renderReport(txns: AnalyticsTxn[], accountIds: number[] = []) {
  const period = resolvePeriod(DEFAULT_SELECTIONS, getTodayISO());
  const account = (id: number) => ({
    id,
    name: `Account ${id}`,
    type: 'Checking',
    onBudget: true,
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
      accountIds,
      categoryIds: [],
      payees: [],
      labelIds: [],
    }),
    accounts: [account(1), account(2)],
    revaluations: [],
    budgetCurrency: 'USD',
    onBudgetAccountIds: new Set([1, 2]),
    categories: [],
    categoryGroups: [],
    labels: [],
    payees: [],
  };
  render(
    <ScenarioReport
      data={data}
      months={monthKeysInRange(period.startDate, period.endDate)}
      accountIds={accountIds}
    />
  );
}

const beside = (label: string) => screen.getByText(label).nextElementSibling;
const income = () => beside('Monthly income');
const spending = () => beside('Monthly spending');

describe('ScenarioReport baseline', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 20, 12));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('averages only the months since the first transaction', () => {
    renderReport([
      opened('2026-10-01', 10_000),
      ...['2026-10', '2026-11'].flatMap((month) => [
        earned(`${month}-05`, 2000),
        spent(`${month}-10`, 3000),
      ]),
    ]);
    expect(income()).toHaveTextContent(/· \$2,000\.00$/);
    expect(spending()).toHaveTextContent(/· \$3,000\.00$/);
    // 8,000 left, 1,000 less each month: below zero in the ninth month.
    expect(screen.getByTestId('report-answer')).toHaveTextContent('runs out in September 2027');
  });

  it('counts later months without activity', () => {
    renderReport([
      opened('2026-08-01', 10_000),
      spent('2026-08-10', 3000),
      earned('2026-11-05', 4000),
    ]);
    expect(income()).toHaveTextContent(/· \$1,000\.00$/);
    expect(spending()).toHaveTextContent(/· \$750\.00$/);
  });

  it('leaves out the opening balance of an account added later', () => {
    renderReport([
      opened('2020-01-01', 500),
      ...monthKeysInRange('2026-01-01', '2026-11-30').map((month) => earned(`${month}-05`, 2000)),
      opened('2026-06-15', 55_000, 2),
    ]);
    expect(income()).toHaveTextContent(/· \$2,000\.00$/);
  });

  it('keeps a reconciliation adjustment, also when the opening is before the period', () => {
    renderReport([opened('2020-01-01', 500), opened('2026-03-15', 1100)]);
    expect(income()).toHaveTextContent(/· \$100\.00$/);
  });

  it('starts with the first month of the selected accounts', () => {
    renderReport(
      [opened('2020-01-01', 5000), opened('2026-10-01', 9000, 2), spent('2026-10-10', 3000, 2)],
      [2]
    );
    expect(spending()).toHaveTextContent(/· \$1,500\.00$/);
  });

  it('never counts the month in progress', () => {
    renderReport([opened('2026-11-01', 9000), spent('2026-11-10', 300), spent('2026-12-10', 900)]);
    expect(spending()).toHaveTextContent(/· \$300\.00$/);
  });

  it('does not fail when this month is the first', () => {
    renderReport([opened('2026-12-05', 9000), spent('2026-12-10', 900)]);
    expect(income()).toHaveTextContent(/· \$0\.00$/);
    expect(spending()).toHaveTextContent(/· \$0\.00$/);
  });
});
