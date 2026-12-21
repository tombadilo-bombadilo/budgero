import { beforeEach, describe, expect, it } from 'vitest';
import {
  activeGoalsForMonth,
  asMilli,
  GoalCalculations,
  GoalPurpose,
  goalRow,
  GoalType,
  isGoalPaused,
  NodeSqlJsAdapter,
  resolveGoalsForMonth,
  ServiceManager,
  type Goal,
  type Services,
} from '../src';
import { allRows } from '../src/database/sql.js';
import type { DatabaseAdapter } from '../src/database/interface.js';

const fields = (target: number) => ({
  type: GoalType.MONTHLY,
  target: asMilli(target * 1000),
  startDate: '2026-01-01',
  targetDate: '',
});

describe('goal pauses', () => {
  let db: DatabaseAdapter;
  let s: Services;
  let budgetId: number;
  let groceries: number;
  let goalId: number;

  const pauses = () =>
    allRows<{ GoalID: number; Period: string }>(
      db,
      'SELECT GoalID, Period FROM goal_pauses ORDER BY GoalID, Period'
    ).map((row) => [row.GoalID, row.Period]);
  const pausedIn = (month: string) =>
    isGoalPaused(s.goals.getGoalByCategoryID(groceries, month), month);

  beforeEach(async () => {
    db = await NodeSqlJsAdapter.create();
    const manager = new ServiceManager();
    await manager.initialize(db);
    s = manager.getServices();
    budgetId = await s.budgets.createBudget({
      name: 'Pauses',
      display_currency: 'USD',
      badge_icon: 'dollar',
      number_format: '123,456.78',
      create_default_categories: false,
    });
    const group = s.categories.addCategoryGroup('Spending', budgetId);
    groceries = s.categories.addCategory(group, budgetId, 'Groceries', '');
    goalId = s.goals.createGoal(GoalType.MONTHLY, groceries, asMilli(200_000), '2026-01-01', '');
  });

  it('changes only the paused month, and leaves the goal row alone', () => {
    const before = goalRow(s.goals.getGoalByCategoryID(groceries, '2026-12'));
    s.goals.setGoalPaused(goalId, '2026-12', true);
    expect(['2026-11', '2026-12', '2027-01'].map(pausedIn)).toEqual([false, true, false]);
    const all = s.goals.getAllGoals();
    expect(activeGoalsForMonth(all, '2026-12')).toEqual([]);
    expect(activeGoalsForMonth(all, '2026-11')).toHaveLength(1);
    // The row stays available to the goal card.
    expect(resolveGoalsForMonth(all, '2026-12')).toHaveLength(1);
    expect(goalRow(s.goals.getGoalByCategoryID(groceries, '2026-12'))).toEqual(before);
  });

  it('is idempotent and resumes', () => {
    s.goals.setGoalPaused(goalId, '2026-12', true);
    s.goals.setGoalPaused(goalId, '2026-12', true);
    expect(pauses()).toEqual([[goalId, '2026-12']]);
    s.goals.setGoalPaused(goalId, '2026-12', false);
    s.goals.setGoalPaused(goalId, '2026-12', false);
    expect(pauses()).toEqual([]);
    expect(s.goals.getAllGoals()[0]).not.toHaveProperty('PausedMonths');
  });

  it('refuses a malformed month and a month without the goal', () => {
    expect(() => s.goals.setGoalPaused(goalId, '2026-13', true)).toThrow('YYYY-MM');
    expect(() => s.goals.setGoalPaused(999, '2026-12', true)).toThrow('does not apply');
    s.goals.endGoalFrom(groceries, '2026-06');
    expect(() => s.goals.setGoalPaused(goalId, '2026-06', true)).toThrow('does not apply');
    expect(pauses()).toEqual([]);
  });

  it('a paused month has no progress, need or excess', () => {
    s.goals.setGoalPaused(goalId, '2026-12', true);
    const finances = { available: 0, assigned: 0, activity: 0 };
    const goal = s.goals.getGoalByCategoryID(groceries, '2026-12');
    expect(GoalCalculations.calculateProgress(goal, finances, '2026-12')).toMatchObject({
      amountNeeded: 0,
      overfundedAmount: 0,
      monthlyTarget: 0,
      percentage: 0,
      isFunded: false,
    });
    expect(GoalCalculations.calculateProgress(goal, finances, '2027-01').amountNeeded).toBe(
      200_000
    );
  });

  it('deleting a goal, an ended timeframe or the category removes their pauses', () => {
    s.goals.setGoalPaused(goalId, '2026-03', true);
    s.goals.setGoalPaused(goalId, '2026-12', true);
    s.goals.endGoalFrom(groceries, '2026-06');
    expect(pauses()).toEqual([[goalId, '2026-03']]);
    s.goals.deleteGoalsForCategory(groceries);
    expect(pauses()).toEqual([]);

    const again = s.goals.createGoal(GoalType.MONTHLY, groceries, asMilli(1000), '2026-01-01', '');
    s.goals.setGoalPaused(again, '2026-12', true);
    s.categories.deleteCategory(groceries);
    expect(pauses()).toEqual([]);
  });

  it('editing a paused goal keeps the pause, also when the edit starts a new timeframe', () => {
    s.goals.setGoalPaused(goalId, '2026-03', true);
    s.goals.setGoalPaused(goalId, '2026-12', true);
    s.goals.updateGoal(groceries, asMilli(300_000), GoalType.MONTHLY, '');
    expect(pausedIn('2026-12')).toBe(true);
    const next = s.goals.setGoalFrom(groceries, '2026-12', null, fields(250));
    expect(pauses()).toEqual([
      [goalId, '2026-03'],
      [next, '2026-12'],
    ]);
    expect(pausedIn('2026-12')).toBe(true);
    // The changed goal now ends before the paused month.
    s.goals.setGoalPaused(next, '2027-05', true);
    s.goals.setGoalFrom(groceries, '2026-12', '2027-01', fields(250));
    expect(pauses()).toEqual([
      [goalId, '2026-03'],
      [next, '2026-12'],
    ]);
  });

  it('counts saved money but no missed month: success rate and streak skip paused months', () => {
    s.goals.deleteGoalsForCategory(groceries);
    const id = s.goals.createGoal(
      GoalType.MONTHLY_SAVINGS,
      groceries,
      asMilli(100_000),
      '2026-01-01',
      '',
      GoalPurpose.SAVINGS
    );
    const history: [string, number][] = [
      ['2026-02', 100_000],
      ['2026-03', 100_000],
      ['2026-04', 0],
      ['2026-05', 100_000],
    ];
    const metrics = () =>
      GoalCalculations.calculateProgress(
        s.goals.getGoalByCategoryID(groceries, '2026-06'),
        {
          available: 300_000,
          assigned: 0,
          activity: 0,
          historicalAssignments: history.map(([month, amount]) => ({ month, amount })),
        },
        '2026-06'
      );
    expect(metrics().timeMetrics).toMatchObject({
      monthsActive: 4,
      successfulMonths: 3,
      longestStreak: 2,
    });
    s.goals.setGoalPaused(id, '2026-04', true);
    expect(metrics().timeMetrics).toMatchObject({
      monthsActive: 3,
      successfulMonths: 3,
      longestStreak: 3,
    });
    expect(metrics().amountSaved).toBe(300_000);
  });

  it('keeps target-date pacing of active months as it was', () => {
    s.goals.deleteGoalsForCategory(groceries);
    const id = s.goals.createGoal(
      GoalType.TARGET_DATE,
      groceries,
      asMilli(400_000),
      '2026-01-01',
      '2026-04-30',
      GoalPurpose.SAVINGS
    );
    const pace = (month: string, history: number[]) =>
      GoalCalculations.calculateProgress(
        s.goals.getGoalByCategoryID(groceries, month) as Goal,
        {
          available: 0,
          assigned: 0,
          activity: 0,
          historicalAssignments: history.map((amount, i) => ({ month: `2026-0${i + 1}`, amount })),
        },
        month
      ).monthlyTarget;
    s.goals.setGoalPaused(id, '2026-02', true);
    // A future pause doesn't change the month before it.
    expect(pace('2026-01', [])).toBe(100_000);
    // Money assigned while paused still counts; the rest spreads over the months left.
    expect(pace('2026-03', [100_000, 0])).toBe(150_000);
    expect(pace('2026-03', [100_000, 100_000])).toBe(100_000);
  });
});
