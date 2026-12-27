import type { GetMonthlyBudgetRow } from '@budgero/core/browser';
import { fillAmount, takeBackAssignments, takeBackCandidates } from './take-back';

const row = (id: number, assigned: number, available: number, extra = {}): GetMonthlyBudgetRow =>
  ({
    CategoryID: id,
    Category: `C${id}`,
    CategoryGroupID: 1,
    CategoryGroup: 'Bills',
    Assigned: assigned,
    Activity: 0,
    Available: available,
    ...extra,
  }) as GetMonthlyBudgetRow;

describe('taking money back into Ready to Assign', () => {
  it('offers categories that hold money, not card payment categories', () => {
    const rows = [
      row(1, 0, 50_000),
      row(2, 0, 0),
      row(3, 0, -10_000),
      row(4, 0, 90_000, { fundingBreakdown: [] }),
    ];
    expect(takeBackCandidates(rows).map((r) => r.CategoryID)).toEqual([1]);
  });

  it('a click takes what is still missing, capped at what the category has', () => {
    expect(fillAmount(50_000, -80_000, {})).toBe(50_000);
    expect(fillAmount(50_000, -80_000, { 1: 50_000 })).toBe(30_000);
    expect(fillAmount(50_000, -80_000, { 1: 80_000 })).toBe(0);
    expect(fillAmount(50_000, -80_000, { 1: 95_000 })).toBe(0);
  });

  it('lowers the assignment, below zero for money carried over from earlier months', () => {
    const rows = [row(1, 20_000, 50_000), row(2, 40_000, 40_000)];
    expect(takeBackAssignments(rows, { 1: 50_000, 2: 0 }, '2026-12', 7)).toEqual([
      { categoryId: 1, amount: -30_000, month: '2026-12', budgetId: 7 },
    ]);
  });
});
