import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GoalPurpose, GoalType, type Goal } from '@budgero/core/browser';
import { asMilli } from '@shared/lib/currency/milli';
import { GoalSection } from './GoalSection';

const mock = vi.hoisted(() => ({
  goal: null as Goal | null,
  setFrom: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: mock.success, error: mock.error } }));
vi.mock('@shared/lib/date-utils', async (load) => ({
  ...(await load<typeof import('@shared/lib/date-utils')>()),
  getTodayISO: () => '2026-09-15',
}));
vi.mock('./GoalForm', () => ({ GoalForm: () => null }));
vi.mock('@features/goal-management/ui/GoalForm', () => ({ GoalForm: () => null }));
vi.mock('@entities/goal/api/useGoals', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useCreateGoal: mutation,
    useUpdateGoal: mutation,
    useDeleteGoal: mutation,
    useSetGoalFrom: () => ({ mutateAsync: mock.setFrom, isPending: false }),
    useSetGoalPaused: mutation,
    useGoalByCategory: () => ({ data: mock.goal, isLoading: false }),
    useGoalTimeframes: () => ({ data: mock.goal ? [mock.goal] : [] }),
    useCategoryFinancials: () => ({ data: { available: 100_000, assigned: 0, activity: 0 } }),
  };
});

const goal = (): Goal => ({
  ID: 11,
  CategoryID: 5,
  Type: GoalType.TARGET_DATE,
  Purpose: GoalPurpose.SAVINGS,
  Target: asMilli(100_000),
  StartDate: '2026-01-01',
  TargetDate: '2026-12-31',
  Recurring: true,
  CycleMonths: 12,
});

const section = (currentMonth: string) =>
  render(
    <GoalSection
      categoryId={5}
      categoryName="Groceries"
      budgetId={7}
      finances={{ available: 100_000, assigned: 0, activity: 0 }}
      currentMonth={currentMonth}
      formatter={new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })}
    />
  );

describe('GoalSection: count all available money', () => {
  beforeEach(() => {
    mock.goal = goal();
    mock.setFrom.mockReset().mockResolvedValue(undefined);
  });

  it('changes only what counts, from the month on screen; amount, cycle and dates stay', async () => {
    section('2026-10');
    await userEvent.click(
      screen.getByRole('button', { name: 'Count all available money instead' })
    );
    expect(mock.setFrom).toHaveBeenCalledWith(
      expect.objectContaining({
        fromMonth: '2026-10',
        type: GoalType.YEARLY,
        purpose: GoalPurpose.SPENDING,
        target: 100_000,
        targetDate: '2026-12-31',
        startDate: '2026-01-01',
        recurring: true,
        cycleMonths: 12,
      })
    );
  });

  it('past months have no switch', () => {
    section('2026-08');
    expect(screen.getByTestId('goal-card-other-money')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Count all available/ })).toBeNull();
  });
});
