import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Goal, GoalProgress } from '@budgero/core/browser';
import { asMilli } from '@shared/lib/currency/milli';
import type { BudgetRow } from '@features/budget-planning/lib/budget-transforms';
import { CategoryRow, type CategoryRowProps } from './CategoryRow';

vi.mock('@features/budget-planning/ui/AvailableInfoPopover', () => ({
  AvailableInfoPopover: () => <span data-testid="available-info" />,
}));

vi.mock('@features/goal-management', () => ({
  GoalSection: (props: { categoryId: number; categoryName: string; compact?: boolean }) => (
    <div data-testid="goal-section">
      {`${props.categoryId}:${props.categoryName}:${String(props.compact)}`}
    </div>
  ),
}));

vi.mock('@entities/budget/api/useGoalFundingSettings', () => ({
  useGoalFundingSettings: () => ({
    CategoryPriorityMode: 'five-levels',
    ShowCategoryPriorities: true,
    isReady: true,
  }),
}));

vi.mock('@entities/category/api/useCategories', () => ({
  useUpdateFundingPriorities: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const baseRow: BudgetRow = {
  id: 'c1',
  name: 'Groceries',
  assigned: asMilli(100_000),
  activity: asMilli(-25_000),
  available: asMilli(75_000),
  totalTransactions: 0,
  isGroup: false,
  categoryId: 1,
  categoryGroupId: 1,
  parentId: 'g1',
  fundingPriority: 2,
};

const goalRow: BudgetRow = {
  ...baseRow,
  goal: { id: 1 } as unknown as Goal,
  goalProgress: { percentage: 42.4 } as unknown as GoalProgress,
  goalStatus: 'offtrack',
};

function renderRow(overrides: Partial<CategoryRowProps> = {}) {
  const props: CategoryRowProps = {
    item: baseRow,
    isExpanded: false,
    isHighlighted: false,
    onEditCategory: vi.fn(),
    onDeleteCategory: vi.fn(),
    onHideCategory: vi.fn(),
    onUpdateAssignment: vi.fn(async () => {}),
    onActivityClick: vi.fn(),
    onMoveMoney: vi.fn(async () => {}),
    globalLocalizer: new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }),
    currentMonth: '2026-08',
    selectedBudgetId: 1,
    isSelected: false,
    onToggleExpand: vi.fn(),
    ...overrides,
  };
  const result = render(<CategoryRow {...props} />);
  return { ...result, props };
}

describe('CategoryRow', () => {
  it('renders the category name, amounts, and available info', () => {
    const { container } = renderRow();
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveAttribute('data-category-id', '1');
    expect(screen.getAllByTitle('Groceries').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$100.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('$75.00').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('available-info').length).toBeGreaterThan(0);
  });

  it('shows goal funding progress while the table row is collapsed', () => {
    renderRow({ item: goalRow });
    expect(screen.getByRole('progressbar', { name: 'Groceries' })).toHaveAttribute(
      'aria-valuenow',
      '42'
    );
    expect(screen.getByText('42%')).toBeInTheDocument();
    expect(screen.queryByTestId('goal-section')).not.toBeInTheDocument();
  });

  it('long pressing a table name selects without also expanding', async () => {
    const user = userEvent.setup();
    const onLongPress = vi.fn();
    const { props } = renderRow({ onLongPress, longPressDuration: 0 });
    await user.pointer([
      { keys: '[TouchA>]', target: screen.getByTitle('Groceries') },
      { keys: '[/TouchA]' },
    ]);
    expect(onLongPress).toHaveBeenCalledOnce();
    expect(props.onToggleExpand).not.toHaveBeenCalled();
  });

  it('toggles via the name cell and shows activity, goal, and actions when expanded', async () => {
    const user = userEvent.setup();
    const { props, unmount } = renderRow();
    const nameCell = screen.getByTitle('Groceries').closest('[aria-expanded]') as HTMLElement;
    expect(nameCell).toHaveAttribute('aria-expanded', 'false');
    expect(nameCell).toHaveRole('button');
    await user.click(nameCell);
    expect(props.onToggleExpand).toHaveBeenCalledTimes(1);
    nameCell.focus();
    await user.keyboard('{Enter}');
    expect(props.onToggleExpand).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Actions')).not.toBeInTheDocument();
    unmount();

    const expanded = renderRow({ isExpanded: true });
    expect(screen.getByText('Activity')).toBeInTheDocument();
    expect(screen.getByText('Actions')).toBeInTheDocument();
    expect(screen.getByTestId('goal-section')).toHaveTextContent('1:Groceries:true');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Hide' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(expanded.props.onEditCategory).toHaveBeenCalledWith(baseRow);
    expect(expanded.props.onHideCategory).toHaveBeenCalledWith(baseRow);
    expect(expanded.props.onDeleteCategory).toHaveBeenCalledWith(baseRow);
  });

  it('omits Hide when no hide handler is given', () => {
    renderRow({ isExpanded: true, onHideCategory: undefined });
    expect(screen.queryByRole('button', { name: 'Hide' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('activity button reports the category when expanded', async () => {
    const { props } = renderRow({ isExpanded: true });
    await userEvent.click(screen.getByTestId('activity-groceries'));
    expect(props.onActivityClick).toHaveBeenCalledWith(1, 'Groceries');
  });

  it('keeps the plain amount when no move handler is given', () => {
    renderRow({ onMoveMoney: undefined });
    expect(screen.getByText('$75.00')).toBeInTheDocument();
  });
});

describe('CategoryRow with a goal paused this month', () => {
  it('shows a neutral Paused label instead of the progress bar and percentage', () => {
    renderRow({ item: { ...baseRow, goalPaused: true, goalStatus: 'none' } });
    expect(screen.getByTestId('goal-paused-label')).toHaveTextContent('Paused');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText(/%$/)).toBeNull();
  });

  it('shows no label while the goal is active', () => {
    renderRow({ item: goalRow });
    expect(screen.queryByTestId('goal-paused-label')).toBeNull();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });
});
