import React from 'react';
import { render, screen, within } from '@testing-library/react';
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

type Variant = {
  label: string;
  mobileLayout: NonNullable<CategoryRowProps['mobileLayout']>;
  layoutVariant: NonNullable<CategoryRowProps['layoutVariant']>;
};

const VARIANTS: Variant[] = [
  { label: 'cards', mobileLayout: 'cards', layoutVariant: 'default' },
  { label: 'compact', mobileLayout: 'compact', layoutVariant: 'default' },
  { label: 'table', mobileLayout: 'table', layoutVariant: 'default' },
  { label: 'desktop-compact', mobileLayout: 'cards', layoutVariant: 'desktop-compact' },
];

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

describe('CategoryRow layouts', () => {
  it.each(VARIANTS)(
    '$label renders the category name and amounts',
    ({ mobileLayout, layoutVariant }) => {
      const { container } = renderRow({ mobileLayout, layoutVariant });
      const root = container.firstElementChild as HTMLElement;
      expect(root).toHaveAttribute('data-category-id', '1');
      expect(screen.getAllByTitle('Groceries').length).toBeGreaterThan(0);
      expect(screen.getAllByText('$100.00').length).toBeGreaterThan(0);
      expect(screen.getAllByText('$75.00').length).toBeGreaterThan(0);
      expect(screen.getAllByTestId('available-info').length).toBeGreaterThan(0);
    }
  );

  it('cards shows Assigned / Activity / Available labels, the activity button and the goal section', () => {
    renderRow({ mobileLayout: 'cards' });
    expect(screen.getByText('Assigned')).toBeInTheDocument();
    expect(screen.getByText('Activity')).toBeInTheDocument();
    expect(screen.getByText('Available')).toBeInTheDocument();
    expect(screen.getByTestId('activity-groceries')).toHaveTextContent('$25.00');
    expect(screen.getByTestId('goal-section')).toHaveTextContent('1:Groceries:true');
  });

  it('compact shows Assigned / Avail. and hides activity + goal until expanded', () => {
    const { unmount } = renderRow({ mobileLayout: 'compact' });
    expect(screen.getByText('Assigned')).toBeInTheDocument();
    expect(screen.getByText('Avail.')).toBeInTheDocument();
    expect(screen.queryByText('Activity')).not.toBeInTheDocument();
    expect(screen.queryByTestId('goal-section')).not.toBeInTheDocument();
    unmount();

    renderRow({ mobileLayout: 'compact', isExpanded: true });
    expect(screen.getByText('Activity')).toBeInTheDocument();
    expect(screen.getByText('$25.00')).toBeInTheDocument();
    expect(screen.getByTestId('goal-section')).toBeInTheDocument();
  });

  it('compact chevron toggles expansion without pressing the row', async () => {
    const onPress = vi.fn();
    const { props, container } = renderRow({ mobileLayout: 'compact', onPress });
    const chevron = container.querySelector('[data-select-handle] > button') as HTMLElement;
    await userEvent.click(chevron);
    expect(props.onToggleExpand).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('desktop-compact renders both the md grid and the mobile twin', () => {
    renderRow({ layoutVariant: 'desktop-compact' });
    expect(screen.getAllByTitle('Groceries')).toHaveLength(1);
    expect(screen.getAllByText('$100.00')).toHaveLength(2);
    expect(screen.getByTestId('activity-groceries')).toBeInTheDocument();
    expect(screen.queryByTestId('goal-section')).toBeInTheDocument();
  });

  it('shows goal progress percent in the card header area (not in desktop-compact)', () => {
    const { unmount } = renderRow({ item: goalRow, mobileLayout: 'cards' });
    expect(screen.getByText('42%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    unmount();
    renderRow({ item: goalRow, layoutVariant: 'desktop-compact' });
    expect(screen.queryByText('42%')).not.toBeInTheDocument();
  });

  it('shows goal funding while the table row is collapsed', () => {
    renderRow({ item: goalRow, mobileLayout: 'table' });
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
    const { props } = renderRow({ mobileLayout: 'table', onLongPress, longPressDuration: 0 });
    await user.pointer([
      { keys: '[TouchA>]', target: screen.getByTitle('Groceries') },
      { keys: '[/TouchA]' },
    ]);
    expect(onLongPress).toHaveBeenCalledOnce();
    expect(props.onToggleExpand).not.toHaveBeenCalled();
  });

  it('table layout toggles via the name cell and shows actions when expanded', async () => {
    const user = userEvent.setup();
    const { props, unmount } = renderRow({ mobileLayout: 'table' });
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

    const expanded = renderRow({ mobileLayout: 'table', isExpanded: true });
    expect(screen.getByText('Activity')).toBeInTheDocument();
    expect(screen.getByText('Actions')).toBeInTheDocument();
    expect(screen.getByTestId('goal-section')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Hide' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(expanded.props.onEditCategory).toHaveBeenCalledWith(baseRow);
    expect(expanded.props.onHideCategory).toHaveBeenCalledWith(baseRow);
    expect(expanded.props.onDeleteCategory).toHaveBeenCalledWith(baseRow);
  });

  it.each(VARIANTS.filter((v) => v.mobileLayout !== 'table'))(
    '$label menu offers Edit / Hide / Delete',
    async ({ mobileLayout, layoutVariant }) => {
      const user = userEvent.setup();
      const { props, container } = renderRow({ mobileLayout, layoutVariant });
      const trigger = container.querySelector('button[aria-haspopup="dialog"]') as HTMLElement;
      await user.click(trigger);
      const menu = screen.getByRole('dialog');
      await user.click(within(menu).getByRole('button', { name: 'Edit' }));
      expect(props.onEditCategory).toHaveBeenCalledWith(baseRow);
      await user.click(within(menu).getByRole('button', { name: 'Hide' }));
      expect(props.onHideCategory).toHaveBeenCalledWith(baseRow);
      await user.click(within(menu).getByRole('button', { name: 'Delete' }));
      expect(props.onDeleteCategory).toHaveBeenCalledWith(baseRow);
    }
  );

  it('menu omits Hide when no hide handler is given', async () => {
    const user = userEvent.setup();
    const { container } = renderRow({ onHideCategory: undefined });
    await user.click(container.querySelector('button[aria-haspopup="dialog"]') as HTMLElement);
    expect(screen.queryByRole('button', { name: 'Hide' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('activity button reports the category', async () => {
    const { props } = renderRow({ mobileLayout: 'cards' });
    await userEvent.click(screen.getByTestId('activity-groceries'));
    expect(props.onActivityClick).toHaveBeenCalledWith(1, 'Groceries');
  });

  it('keeps the plain amount when no move handler is given', () => {
    renderRow({ mobileLayout: 'cards', onMoveMoney: undefined });
    expect(screen.getByText('$75.00')).toBeInTheDocument();
  });
});
