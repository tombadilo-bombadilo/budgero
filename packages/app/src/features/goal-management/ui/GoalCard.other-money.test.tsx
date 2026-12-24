import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GoalPurpose, GoalType, type Goal } from '@budgero/core/browser';
import { asMilli } from '@shared/lib/currency/milli';
import { GoalCard } from './GoalCard';

const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const goal = (extra: Partial<Goal> = {}): Goal => ({
  ID: 1,
  CategoryID: 1,
  Type: GoalType.TARGET_DATE,
  Purpose: GoalPurpose.SAVINGS,
  Target: asMilli(100_000),
  StartDate: '2026-01-01',
  TargetDate: '2026-12-31',
  Recurring: true,
  CycleMonths: 12,
  ...extra,
});

// $100 available, but only $80 of it was assigned since January.
const finances = {
  available: 100_000,
  assigned: 6_510,
  activity: 0,
  historicalAssignments: [{ month: '2026-01', amount: 73_490 }],
};

const card = (props: Partial<React.ComponentProps<typeof GoalCard>> = {}) =>
  render(
    <GoalCard
      goal={goal()}
      categoryName="Insurance"
      finances={finances}
      currentMonth="2026-12"
      formatter={formatter}
      {...props}
    />
  );

describe('GoalCard: money the goal does not count', () => {
  it.each([true, false])('explains it and offers the switch (compact: %s)', async (compact) => {
    const onCountAvailable = vi.fn();
    card({ compact, onCountAvailable });
    expect(screen.getByTestId('goal-card-other-money')).toHaveTextContent(
      '$100.00 is available, but this goal only counts the $80.00 you assigned in its cycle.'
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Count all available money instead' })
    );
    expect(onCountAvailable).toHaveBeenCalledTimes(1);
  });

  it('says nothing when the balance is below the target, or the goal counts the balance', () => {
    const { unmount } = card({ finances: { ...finances, available: 99_000 } });
    expect(screen.queryByTestId('goal-card-other-money')).toBeNull();
    unmount();
    card({ goal: goal({ Type: GoalType.YEARLY, Purpose: GoalPurpose.SPENDING }) });
    expect(screen.queryByTestId('goal-card-other-money')).toBeNull();
  });
});
