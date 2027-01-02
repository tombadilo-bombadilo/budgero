import { GoalPurpose, GoalType, type GetMonthlyBudgetRow, type Goal } from '@budgero/core/browser';
import { useUiStore } from '@shared/store/useUiStore';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getMonthlyTarget, getTargetFundedPercent, type BudgetGroupTotals, type Sensors } from '.';
import { transformBudgetRows, type BudgetRow } from '../../lib/budget-transforms';
import { DesktopBudgetTableView } from './DesktopBudgetTableView';

const mocks = vi.hoisted(() => ({
  allTransactions: [] as Record<string, unknown>[],
  projectedTransactions: [] as Record<string, unknown>[],
  recurringTemplates: [] as Record<string, unknown>[],
}));

vi.mock('@shared/lib/date-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/lib/date-utils')>();
  return { ...actual, getTodayISO: () => '2026-10-15' };
});

vi.mock('@features/budget-planning/ui/AvailableInfoPopover', () => ({
  AvailableInfoPopover: () => null,
}));

vi.mock('@entities/budget/api/useGoalFundingSettings', () => ({
  useGoalFundingSettings: () => ({
    CategoryPriorityMode: 'five-levels',
    ShowCategoryPriorities: true,
    isReady: true,
  }),
}));

vi.mock('@shared/hooks/useUserPreferences', () => ({
  useCompactBudgetRows: () => ({ data: false }),
}));

vi.mock('@entities/transaction/api/queries', () => ({
  useAllTransactionsAnalytics: () => ({ data: mocks.allTransactions }),
}));

vi.mock('@entities/recurring/api/useRecurringTransactions', () => ({
  useProjectedTransactions: () => ({ data: mocks.projectedTransactions }),
  useRecurringTemplates: () => ({ data: mocks.recurringTemplates }),
}));

const MONTH = '2026-10';

const budgetRow = (categoryId: number, category: string, assigned: number): GetMonthlyBudgetRow =>
  ({
    CategoryID: categoryId,
    Category: category,
    CategoryGroupID: 1,
    CategoryGroup: 'Bills',
    Assigned: assigned,
    Activity: 0,
    Available: assigned,
    TotalTransactionCount: 0,
  }) as unknown as GetMonthlyBudgetRow;

const goal = (categoryId: number, target: number, type: GoalType): Goal => ({
  ID: categoryId,
  CategoryID: categoryId,
  Type: type,
  Purpose: GoalPurpose.SPENDING,
  Target: target as Goal['Target'],
  StartDate: '2026-10-01',
});

const rows = transformBudgetRows(
  [budgetRow(1, 'Rent', 1_000_000), budgetRow(2, 'Phone', 30_000), budgetRow(3, 'Misc', 0)],
  [goal(1, 1_200_000, GoalType.MONTHLY), goal(2, 50_000, GoalType.MONTHLY)],
  MONTH
);

function groupTotals(rows: BudgetRow[]): Map<string, BudgetGroupTotals> {
  const totals = new Map<string, BudgetGroupTotals>();
  for (const row of rows) {
    if (row.isGroup || !row.parentId) continue;
    const current = totals.get(row.parentId) ?? { assigned: 0, activity: 0, available: 0 };
    current.assigned += row.assigned;
    const target = getMonthlyTarget(row);
    if (target !== null) {
      current.target = (current.target ?? 0) + target;
      current.targetFunded =
        (current.targetFunded ?? 0) + (target * getTargetFundedPercent(row)) / 100;
    }
    totals.set(row.parentId, current);
  }
  return totals;
}

function renderTable(data = rows) {
  render(
    <DesktopBudgetTableView
      data={data}
      collapsedGroups={new Set()}
      groupTotals={groupTotals(data)}
      onToggleGroup={() => {}}
      onAddCategory={() => {}}
      onUpdateGroup={async () => {}}
      onDeleteGroup={async () => {}}
      onEditCategory={() => {}}
      onDeleteCategory={() => {}}
      onUpdateAssignment={async () => {}}
      onActivityClick={() => {}}
      globalLocalizer={new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })}
      currentMonth={MONTH}
      selectedBudgetId={1}
      disableSelection
      disableDrag
      sensors={[] as unknown as Sensors}
      onDragStart={() => {}}
      onDragOver={() => {}}
      onDragEnd={() => {}}
      overId={null}
    />
  );
}

describe('DesktopBudgetTableView target column', () => {
  afterEach(() => {
    if (useUiStore.getState().showBudgetTargetColumn) {
      useUiStore.getState().toggleBudgetTargetColumn();
    }
  });

  it('is hidden by default', () => {
    renderTable();
    expect(screen.queryByRole('columnheader', { name: 'Target' })).toBeNull();
    expect(screen.queryByTestId('target-rent')).toBeNull();
  });

  it('shows each goal target, a dash without a goal, and the group subtotal', () => {
    useUiStore.getState().toggleBudgetTargetColumn();
    renderTable();

    expect(screen.getByRole('columnheader', { name: 'Target' })).toBeInTheDocument();
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers[headers.length - 1]).toBe('Target');

    // Rent: $1,000 of $1,200 available → 83% funded; Phone: $30 of $50 → 60%.
    expect(screen.getByTestId('target-rent')).toHaveTextContent('$1,200.00');
    expect(screen.getByTestId('target-rent').querySelector('[data-funded]')).toHaveAttribute(
      'data-funded',
      '83'
    );
    expect(screen.getByTestId('target-phone')).toHaveTextContent('$50.00');
    expect(screen.getByTestId('target-phone').querySelector('[data-funded]')).toHaveAttribute(
      'data-funded',
      '60'
    );
    expect(screen.getByTestId('target-misc')).toHaveTextContent('—');

    // Group: $1,250 target, $1,030 of it funded → 82%.
    const groupRow = screen.getByText('Bills').closest('tr');
    expect(groupRow).not.toBeNull();
    const groupPill = within(groupRow as HTMLElement)
      .getByText('$1,250.00')
      .closest('[data-funded]');
    expect(groupPill).toHaveAttribute('data-funded', '82');
  });

  it('caches the choice on this device, off included (an explicit choice, not the default)', () => {
    useUiStore.getState().toggleBudgetTargetColumn();
    expect(localStorage.getItem('budgero:budget-target-column')).toBe('1');
    useUiStore.getState().toggleBudgetTargetColumn();
    expect(localStorage.getItem('budgero:budget-target-column')).toBe('0');
  });

  it('a goal paused this month: a dash, a Paused label, no colour, not in the subtotal', () => {
    useUiStore.getState().toggleBudgetTargetColumn();
    renderTable(
      transformBudgetRows(
        [budgetRow(1, 'Rent', 1_000_000), budgetRow(2, 'Phone', 30_000)],
        [
          { ...goal(1, 1_200_000, GoalType.MONTHLY), PausedMonths: [MONTH] },
          goal(2, 50_000, GoalType.MONTHLY),
        ],
        MONTH
      )
    );
    const rent = screen.getByText('Rent').closest('tr') as HTMLElement;
    const phone = screen.getByText('Phone').closest('tr') as HTMLElement;
    expect(within(rent).getByTestId('goal-paused-label')).toBeInTheDocument();
    expect(within(phone).queryByTestId('goal-paused-label')).toBeNull();
    expect(screen.getByTestId('target-rent')).toHaveTextContent('—');

    const group = screen.getByText('Bills').closest('tr') as HTMLElement;
    expect(within(group).getByText('$50.00')).toBeInTheDocument();
  });
});

describe('Goal progress bars', () => {
  afterEach(() => useUiStore.getState().setShowBudgetGoalBars(false));

  it('are off by default', () => {
    renderTable();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('show how much of each goal is funded, only for categories with an active goal', () => {
    useUiStore.getState().setShowBudgetGoalBars(true);
    renderTable(
      transformBudgetRows(
        [budgetRow(1, 'Rent', 1_000_000), budgetRow(2, 'Phone', 30_000), budgetRow(3, 'Misc', 0)],
        [
          goal(1, 1_200_000, GoalType.MONTHLY),
          { ...goal(2, 50_000, GoalType.MONTHLY), PausedMonths: [MONTH] },
        ],
        MONTH
      )
    );
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    expect(screen.getByRole('progressbar', { name: 'Rent' })).toHaveAttribute(
      'aria-valuenow',
      '83'
    );
  });
});

describe('DesktopBudgetTableView Activity options', () => {
  // Base budget rows: Rent activity includes -$200 past + -$100 future scheduled = -$300;
  // Phone activity is -$10 past; Misc is 0.
  const activityRows = transformBudgetRows(
    [
      { ...budgetRow(1, 'Rent', 1_000_000), Activity: -300_000 as GetMonthlyBudgetRow['Activity'] },
      { ...budgetRow(2, 'Phone', 50_000), Activity: -10_000 as GetMonthlyBudgetRow['Activity'] },
      budgetRow(3, 'Misc', 0),
    ],
    [],
    MONTH
  );

  beforeEach(() => {
    localStorage.removeItem('budget-activity-include-scheduled-transactions');
    localStorage.removeItem('budget-activity-include-recurrent-transactions');
    mocks.allTransactions = [
      // Past transaction (must never be subtracted).
      { Date: '2026-10-10', CategoryID: 1, InflowConverted: 0, OutflowConverted: 200_000 },
      // Scheduled transaction within current month.
      { Date: '2026-10-20', CategoryID: 1, InflowConverted: 0, OutflowConverted: 100_000 },
      // Scheduled transaction in a different month (ignored).
      { Date: '2026-11-05', CategoryID: 1, InflowConverted: 0, OutflowConverted: 999_000 },
    ];
    mocks.projectedTransactions = [
      // Past/today projected occurrence (ignored — only future > 2026-10-15).
      {
        Date: '2026-10-15',
        CategoryID: 1,
        Category: 'Rent',
        RecurringTransactionID: 10,
        InflowConverted: 0,
        OutflowConverted: 500_000,
      },
      // Future regular projected occurrence for Rent (-$50).
      {
        Date: '2026-10-25',
        CategoryID: 1,
        Category: 'Rent',
        RecurringTransactionID: 11,
        InflowConverted: 0,
        OutflowConverted: 50_000,
      },
      // Future split projected occurrence contributing -$20 to Phone and -$15 to Misc.
      {
        Date: '2026-10-28',
        CategoryID: null,
        Category: 'Split',
        RecurringTransactionID: 12,
        InflowConverted: 0,
        OutflowConverted: 35_000,
      },
    ];
    mocks.recurringTemplates = [
      {
        id: 12,
        splits: [
          {
            categoryId: 2,
            transferAccountId: null,
            memo: '',
            payee: '',
            inflow: 0,
            outflow: 20_000,
          },
          {
            categoryId: 3,
            transferAccountId: null,
            memo: '',
            payee: '',
            inflow: 0,
            outflow: 15_000,
          },
        ],
      },
    ];
  });

  afterEach(() => {
    mocks.allTransactions = [];
    mocks.projectedTransactions = [];
    mocks.recurringTemplates = [];
    localStorage.removeItem('budget-activity-include-scheduled-transactions');
    localStorage.removeItem('budget-activity-include-recurrent-transactions');
  });

  it('includes both scheduled and recurrent transactions by default', () => {
    renderTable(activityRows);

    // Rent: -$300 (base) + -$50 (recurrent) = -$350
    expect(screen.getByTestId('activity-rent')).toHaveTextContent('$350.00');
    // Phone: -$10 (base) + -$20 (split recurrent) = -$30
    expect(screen.getByTestId('activity-phone')).toHaveTextContent('$30.00');
    // Misc: $0 (base) + -$15 (split recurrent) = -$15
    expect(screen.getByTestId('activity-misc')).toHaveTextContent('$15.00');
  });

  it('toggles "Include Scheduled transactions" off and on while persisting the choice', async () => {
    const user = userEvent.setup();
    renderTable(activityRows);

    await user.click(screen.getByRole('button', { name: 'Activity display options' }));
    const scheduledItem = await screen.findByRole('menuitemcheckbox', {
      name: 'Include Scheduled transactions',
    });
    expect(scheduledItem).toHaveAttribute('data-state', 'checked');

    await user.click(scheduledItem);
    expect(localStorage.getItem('budget-activity-include-scheduled-transactions')).toBe('false');
    // Rent drops the -$100 future scheduled tx: -$200 (past) + -$50 (recurrent) = -$250
    expect(screen.getByTestId('activity-rent')).toHaveTextContent('$250.00');
    // Phone & Misc keep their recurrent amounts.
    expect(screen.getByTestId('activity-phone')).toHaveTextContent('$30.00');
    expect(screen.getByTestId('activity-misc')).toHaveTextContent('$15.00');

    await user.click(scheduledItem);
    expect(localStorage.getItem('budget-activity-include-scheduled-transactions')).toBe('true');
    expect(screen.getByTestId('activity-rent')).toHaveTextContent('$350.00');
  });

  it('toggles "Include Recurrent transactions" off and on while persisting the choice', async () => {
    const user = userEvent.setup();
    renderTable(activityRows);

    await user.click(screen.getByRole('button', { name: 'Activity display options' }));
    const recurrentItem = await screen.findByRole('menuitemcheckbox', {
      name: 'Include Recurrent transactions',
    });
    expect(recurrentItem).toHaveAttribute('data-state', 'checked');

    await user.click(recurrentItem);
    expect(localStorage.getItem('budget-activity-include-recurrent-transactions')).toBe('false');
    // Only base (past + scheduled) amounts remain.
    expect(screen.getByTestId('activity-rent')).toHaveTextContent('$300.00');
    expect(screen.getByTestId('activity-phone')).toHaveTextContent('$10.00');
    expect(screen.getByTestId('activity-misc')).toHaveTextContent('$0.00');

    await user.click(recurrentItem);
    expect(localStorage.getItem('budget-activity-include-recurrent-transactions')).toBe('true');
    expect(screen.getByTestId('activity-rent')).toHaveTextContent('$350.00');
    expect(screen.getByTestId('activity-phone')).toHaveTextContent('$30.00');
    expect(screen.getByTestId('activity-misc')).toHaveTextContent('$15.00');
  });

  it('excludes both future scheduled and recurrent transactions when both are disabled', async () => {
    const user = userEvent.setup();
    renderTable(activityRows);

    await user.click(screen.getByRole('button', { name: 'Activity display options' }));
    await user.click(
      await screen.findByRole('menuitemcheckbox', { name: 'Include Scheduled transactions' })
    );
    await user.click(
      await screen.findByRole('menuitemcheckbox', { name: 'Include Recurrent transactions' })
    );

    // Only past Rent (-$200) and past Phone (-$10) remain.
    expect(screen.getByTestId('activity-rent')).toHaveTextContent('$200.00');
    expect(screen.getByTestId('activity-phone')).toHaveTextContent('$10.00');
    expect(screen.getByTestId('activity-misc')).toHaveTextContent('$0.00');
  });
});
