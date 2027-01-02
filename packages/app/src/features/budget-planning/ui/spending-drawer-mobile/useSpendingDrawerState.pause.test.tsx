import { renderHook } from '@testing-library/react';
import { GoalPurpose, GoalType, type Goal } from '@budgero/core/browser';
import { asMilli } from '@shared/lib/currency/milli';
import { useSpendingDrawerState } from './useSpendingDrawerState';

const mock = vi.hoisted(() => ({
  goals: [] as Goal[],
  transactions: [
    { ID: 1, Date: '2026-09-02', Outflow: 5_000, OutflowConverted: 5_000, InflowConverted: 0 },
  ],
}));

vi.mock('@entities/goal/api/useGoals', () => ({
  useGoalsByCategories: () => ({ data: mock.goals }),
}));
vi.mock('@entities/account/api/useAccounts', () => ({ useAccounts: () => ({ data: [] }) }));
vi.mock('@entities/category/api/useCategories', () => ({
  useCategories: () => ({ data: [{ ID: 5, Name: 'Groceries' }] }),
}));
vi.mock('@entities/transaction/api/useTransactions', () => ({
  useTransactionsByCategoryAndMonth: () => ({ data: mock.transactions, isLoading: false }),
  useDeleteTransaction: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('@entities/recurring/api/useRecurringTransactions', () => ({
  useProjectedTransactions: () => ({ data: [] }),
  useRecurringTemplates: () => ({ data: [] }),
}));
vi.mock('@features/transactions/api/useTransactionCellCommit', () => ({
  useTransactionCellCommit: () => ({ mutate: vi.fn() }),
}));
vi.mock('@features/transactions/ui/reconciled-edit', () => ({
  confirmReconciledDelete: vi.fn(),
}));

const category = { id: 5, name: 'Groceries' };
const goal: Goal = {
  ID: 1,
  CategoryID: 5,
  Type: GoalType.MONTHLY,
  Purpose: GoalPurpose.SPENDING,
  Target: asMilli(300_000),
  StartDate: '2026-01-01',
  PausedMonths: ['2026-09'],
};

const drawer = (month: string) =>
  renderHook(() => useSpendingDrawerState(category, month)).result.current;

describe('spending drawer with a goal paused in September', () => {
  beforeEach(() => {
    mock.goals = [goal];
  });

  it('shows no goal status, allowance or budget pace, and still counts the spending', () => {
    const state = drawer('2026-09');
    expect(state.goalStatus).toBeNull();
    expect(state.dailyAllowance).toBeNull();
    expect(state.shouldShowBudgetPace).toBe(false);
    expect(state.totalSpent).toBe(5_000);
  });

  it('keeps them in other months', () => {
    const state = drawer('2026-10');
    expect(state.goalStatus).not.toBeNull();
    expect(state.shouldShowBudgetPace).toBe(true);
  });
});
