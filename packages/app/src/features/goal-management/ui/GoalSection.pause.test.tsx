import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GoalPurpose, GoalType, type Goal } from '@budgero/core/browser';
import { asMilli } from '@shared/lib/currency/milli';
import { GoalSection } from './GoalSection';

const mock = vi.hoisted(() => ({
  goal: null as Goal | null,
  setPaused: vi.fn(),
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
    useSetGoalFrom: mutation,
    useSetGoalPaused: () => ({ mutateAsync: mock.setPaused, isPending: false }),
    useGoalByCategory: () => ({ data: mock.goal, isLoading: false }),
    useGoalTimeframes: () => ({ data: mock.goal ? [mock.goal] : [] }),
    useCategoryFinancials: () => ({ data: { available: 100_000, assigned: 100_000, activity: 0 } }),
  };
});

const goal = (extra: Partial<Goal> = {}): Goal => ({
  ID: 11,
  CategoryID: 5,
  Type: GoalType.MONTHLY,
  Purpose: GoalPurpose.SPENDING,
  Target: asMilli(700_000),
  StartDate: '2026-01-01',
  ...extra,
});

const section = (currentMonth: string, compact = false) =>
  render(
    <GoalSection
      categoryId={5}
      categoryName="Groceries"
      budgetId={7}
      finances={{ available: 100_000, assigned: 100_000, activity: 0 }}
      currentMonth={currentMonth}
      formatter={new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })}
      compact={compact}
    />
  );

describe('GoalSection: pause for one month', () => {
  beforeEach(() => {
    mock.goal = goal();
    mock.setPaused.mockReset().mockResolvedValue(undefined);
    mock.success.mockReset();
    mock.error.mockReset();
  });

  it.each([true, false])('pauses the month on screen (compact: %s)', async (compact) => {
    section('2026-10', compact);
    await userEvent.click(screen.getByRole('button', { name: 'Pause for October 2026' }));
    expect(mock.setPaused).toHaveBeenCalledWith({
      goalId: 11,
      month: '2026-10',
      paused: true,
      budgetId: 7,
    });
    await waitFor(() => expect(mock.success).toHaveBeenCalledWith('Goal paused for October 2026'));
  });

  it.each([true, false])(
    'a paused goal is neutral and can be resumed (compact: %s)',
    async (compact) => {
      mock.goal = goal({ PausedMonths: ['2026-09'] });
      section('2026-09', compact);
      const card = screen.getByTestId('goal-card-paused');
      expect(card).toHaveTextContent('Monthly Available Target');
      expect(card).toHaveTextContent('Paused');
      expect(card).toHaveTextContent('$700.00');
      expect(card).toHaveTextContent('This goal is paused for September 2026.');
      expect(card).not.toHaveTextContent('%');
      expect(screen.queryByRole('progressbar')).toBeNull();
      expect(screen.queryByTestId('goal-card-status')).toBeNull();
      expect(screen.getByTitle('Edit Goal')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Resume for September 2026' }));
      expect(mock.setPaused).toHaveBeenCalledWith(
        expect.objectContaining({ month: '2026-09', paused: false })
      );
    }
  );

  it('other months of the same goal stay active', () => {
    mock.goal = goal({ PausedMonths: ['2026-09'] });
    section('2026-10');
    expect(screen.queryByTestId('goal-card-paused')).toBeNull();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('past months have no control, paused or not', () => {
    const { unmount } = section('2026-08');
    expect(screen.queryByTestId('goal-pause-toggle')).toBeNull();
    unmount();
    mock.goal = goal({ PausedMonths: ['2026-08'] });
    section('2026-08');
    expect(screen.getByTestId('goal-card-paused')).toBeInTheDocument();
    expect(screen.queryByTestId('goal-pause-toggle')).toBeNull();
  });
});
