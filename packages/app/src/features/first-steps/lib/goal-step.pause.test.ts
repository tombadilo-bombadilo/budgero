import { describe, expect, it } from 'vitest';
import { GoalPurpose, GoalType, type GetMonthlyBudgetRow, type Goal } from '@budgero/core/browser';
import { asMilli } from '@shared/lib/currency/milli';
import { pickGoalToFund } from './goal-step';

const goal = (id: number, paused = false): Goal => ({
  ID: id,
  CategoryID: id,
  Type: GoalType.MONTHLY,
  Purpose: GoalPurpose.SPENDING,
  Target: asMilli(100_000),
  StartDate: '2026-01-01',
  ...(paused ? { PausedMonths: ['2026-09'] } : {}),
});
const rows = [1, 2].map((id) => ({
  CategoryID: id,
  Category: `Category ${id}`,
  Assigned: 0,
  Available: 0,
  Activity: 0,
})) as unknown as GetMonthlyBudgetRow[];

describe('pickGoalToFund with paused goals', () => {
  it('never suggests a goal paused this month', () => {
    expect(pickGoalToFund([goal(1), goal(2, true)], rows, '2026-09')?.categoryId).toBe(1);
    expect(pickGoalToFund([goal(1), goal(2, true)], rows, '2026-10')?.categoryId).toBe(2);
    expect(pickGoalToFund([goal(1, true)], rows, '2026-09')).toBeNull();
  });
});
