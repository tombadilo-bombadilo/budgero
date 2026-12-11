import { renderHook } from '@testing-library/react';
import type { GetMonthlyBudgetRow } from '@budgero/core/browser';
import { asMilli } from '@shared/lib/currency/milli';
import { builtinFilter, type BudgetViewFilter } from '@features/budget-views/lib/budget-views';
import { useBudgetTableState } from './useBudgetTableState';

vi.mock('@entities/goal/api/useGoals', () => ({
  useCycleFinancialsForGoals: () => ({ data: undefined }),
}));

const raw = (
  groupId: number,
  group: string,
  categoryId: number,
  category: string,
  available: number,
  activity = 0
): GetMonthlyBudgetRow => ({
  Category: category,
  CategoryID: categoryId,
  CategoryGroup: group,
  CategoryGroupID: groupId,
  Assigned: asMilli(0),
  Activity: asMilli(activity),
  Available: asMilli(available),
});

const rows = [
  raw(1, 'Bills', 11, 'Rent', 0, -900_000),
  raw(1, 'Bills', 12, 'Power', 40_000),
  raw(2, 'Fun', 21, 'Games', -5_000, -5_000),
  raw(3, 'Savings', 31, 'Car', 100_000),
];

function shown(viewFilter?: BudgetViewFilter) {
  const { result } = renderHook(() =>
    useBudgetTableState({
      rawRows: rows,
      goals: [],
      currentMonth: '2026-12',
      currencyCode: 'USD',
      viewFilter,
    })
  );
  return result.current.data.map((row) => row.name);
}

describe('useBudgetTableState views', () => {
  it('shows everything by default', () => {
    expect(shown()).toEqual(['Bills', 'Rent', 'Power', 'Fun', 'Games', 'Savings', 'Car']);
  });

  it('built-in views keep only matching categories and their groups', () => {
    expect(shown(builtinFilter('available'))).toEqual(['Bills', 'Power', 'Savings', 'Car']);
    expect(shown(builtinFilter('overspent'))).toEqual(['Fun', 'Games']);
    expect(shown(builtinFilter('activity'))).toEqual(['Bills', 'Rent', 'Fun', 'Games']);
  });

  it('a saved view limits to its groups and categories, then applies its condition', () => {
    const bills: BudgetViewFilter = {
      condition: 'all',
      groupIds: new Set([1]),
      categoryIds: new Set([31]),
    };
    expect(shown(bills)).toEqual(['Bills', 'Rent', 'Power', 'Savings', 'Car']);
    expect(shown({ ...bills, condition: 'available' })).toEqual([
      'Bills',
      'Power',
      'Savings',
      'Car',
    ]);
  });

  it('group totals add up only the categories the view shows', () => {
    const { result } = renderHook(() =>
      useBudgetTableState({
        rawRows: rows,
        goals: [],
        currentMonth: '2026-12',
        currencyCode: 'USD',
        viewFilter: builtinFilter('available'),
      })
    );
    const bills = result.current.data.find((row) => row.name === 'Bills');
    expect(bills?.available).toBe(40_000);
    // The table adds up its group totals from viewRows.
    expect(result.current.viewRows.map((row) => row.name)).toEqual([
      'Bills',
      'Power',
      'Savings',
      'Car',
    ]);
  });
});
