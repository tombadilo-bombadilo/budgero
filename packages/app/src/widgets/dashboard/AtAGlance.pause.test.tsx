import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { format } from 'date-fns';
import { GoalPurpose, GoalType, type Goal } from '@budgero/core/browser';
import { asMilli } from '@shared/lib/currency/milli';
import { useUiStore } from '@shared/store/useUiStore';
import { AtAGlance } from './AtAGlance';

const mock = vi.hoisted(() => ({ goals: [] as Goal[] }));

vi.mock('@features/analytics/api/useAnalyticsQueries', () => ({
  useIncomeExpenseByPeriod: () => ({ data: [] }),
  useOnBudgetBalance: () => ({ data: 0 }),
}));
vi.mock('@entities/transaction/api/useTransactions', () => ({
  useAllAccountsMonthlyTransactions: () => ({ data: [] }),
}));
vi.mock('@entities/budget/api/useMonthlyBudget', () => ({
  useMonthlyBudget: () => ({
    data: [
      { CategoryID: 1, Category: 'Rent', Available: 100_000, Assigned: 100_000, Activity: 0 },
      { CategoryID: 2, Category: 'Phone', Available: 0, Assigned: 0, Activity: 0 },
    ],
  }),
  useTotalAssignedForBudgetPace: () => ({ data: 0 }),
  useReadyToAssign: () => ({ data: 0 }),
}));
vi.mock('@entities/goal/api/useGoals', () => ({
  useGoalsForMonth: () => ({ data: mock.goals }),
  useCycleFinancialsForGoals: () => ({ data: {} }),
}));
vi.mock('@entities/recurring/api/useRecurringTransactions', () => ({
  useRecurringOccurrences: () => ({ data: [] }),
  useProjectedTransactions: () => ({ data: [] }),
  useRecurringTemplates: () => ({ data: [] }),
}));
vi.mock('@entities/account/api/useAccounts', () => ({
  useAccounts: () => ({ data: [] }),
}));
vi.mock('@entities/category/api/useCategories', () => ({
  useCategories: () => ({ data: [] }),
}));

const thisMonth = format(new Date(), 'yyyy-MM');
const goal = (id: number, paused: boolean): Goal => ({
  ID: id,
  CategoryID: id,
  Type: GoalType.MONTHLY,
  Purpose: GoalPurpose.SPENDING,
  Target: asMilli(100_000),
  StartDate: '2020-01-01',
  ...(paused ? { PausedMonths: [thisMonth] } : {}),
});

const show = () =>
  render(
    <MemoryRouter>
      <AtAGlance />
    </MemoryRouter>
  );

describe('Goals Progress on the dashboard', () => {
  beforeEach(() => {
    useUiStore.setState({
      globalLocalizer: new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }),
    });
  });

  it('leaves goals paused this month out of the list and the count', () => {
    mock.goals = [goal(1, false), goal(2, true)];
    show();
    expect(screen.getByText('1/1')).toBeInTheDocument();
    expect(screen.getByText('Rent')).toBeInTheDocument();
    expect(screen.queryByText('Phone')).toBeNull();
  });

  it('says so when every goal is paused', () => {
    mock.goals = [goal(1, true), goal(2, true)];
    show();
    expect(screen.getByText('All goals are paused this month')).toBeInTheDocument();
  });
});
