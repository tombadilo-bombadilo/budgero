import { describe, expect, it } from 'vitest';
import {
  builtinFilter,
  isEverythingView,
  matchesBudgetView,
  parseBudgetViewKey,
  parseSavedBudgetViews,
  resolveBudgetView,
  type BudgetViewFilter,
  type BudgetViewRow,
} from './budget-views';

const row = (over: Partial<BudgetViewRow> = {}): BudgetViewRow => ({
  categoryId: 10,
  categoryGroupId: 1,
  assigned: 0,
  activity: 0,
  available: 0,
  ...over,
});

const noGoal = () => false;

describe('matchesBudgetView', () => {
  it('built-in conditions read the month figures', () => {
    expect(matchesBudgetView(builtinFilter('available'), row({ available: 1 }), noGoal)).toBe(true);
    expect(matchesBudgetView(builtinFilter('available'), row({ available: 0 }), noGoal)).toBe(
      false
    );
    expect(matchesBudgetView(builtinFilter('overspent'), row({ available: -1 }), noGoal)).toBe(
      true
    );
    expect(matchesBudgetView(builtinFilter('overspent'), row({ available: 5 }), noGoal)).toBe(
      false
    );
    expect(matchesBudgetView(builtinFilter('activity'), row({ activity: -2500 }), noGoal)).toBe(
      true
    );
    expect(matchesBudgetView(builtinFilter('activity'), row(), noGoal)).toBe(false);
    expect(matchesBudgetView(builtinFilter('assigned'), row({ assigned: 100 }), noGoal)).toBe(true);
    expect(matchesBudgetView(builtinFilter('all'), row(), noGoal)).toBe(true);
  });

  it('goal conditions ask the goal matcher for their kind', () => {
    const asked: string[] = [];
    const goal = (kind: 'underfunded' | 'overfunded') => {
      asked.push(kind);
      return kind === 'underfunded';
    };
    expect(matchesBudgetView(builtinFilter('underfunded'), row(), goal)).toBe(true);
    expect(matchesBudgetView(builtinFilter('overfunded'), row(), goal)).toBe(false);
    expect(asked).toEqual(['underfunded', 'overfunded']);
  });

  it('a saved view shows only its groups and categories, and then its condition', () => {
    const filter: BudgetViewFilter = {
      condition: 'available',
      groupIds: new Set([1]),
      categoryIds: new Set([99]),
    };
    // In a chosen group, with money.
    expect(matchesBudgetView(filter, row({ available: 5 }), noGoal)).toBe(true);
    // In a chosen group, no money.
    expect(matchesBudgetView(filter, row(), noGoal)).toBe(false);
    // A chosen single category in another group.
    expect(
      matchesBudgetView(filter, row({ categoryId: 99, categoryGroupId: 2, available: 1 }), noGoal)
    ).toBe(true);
    // Neither.
    expect(
      matchesBudgetView(filter, row({ categoryId: 50, categoryGroupId: 2, available: 1 }), noGoal)
    ).toBe(false);
  });

  it('only "all categories" counts as showing everything', () => {
    expect(isEverythingView(builtinFilter('all'))).toBe(true);
    expect(isEverythingView(builtinFilter('overspent'))).toBe(false);
    expect(
      isEverythingView({ condition: 'all', groupIds: new Set([1]), categoryIds: new Set() })
    ).toBe(false);
  });
});

describe('stored views', () => {
  it('keeps usable entries, cleans their fields and sorts oldest first', () => {
    const views = parseSavedBudgetViews({
      b: { name: ' Bills ', condition: 'overspent', groupIds: [3, 3, 'x'], createdAt: 2 },
      a: { name: 'Kids', condition: 'nope', categoryIds: [7], createdAt: 1 },
      empty: { name: '   ' },
      junk: 'x',
    });
    expect(views).toEqual([
      { id: 'a', name: 'Kids', condition: 'all', groupIds: [], categoryIds: [7], createdAt: 1 },
      {
        id: 'b',
        name: 'Bills',
        condition: 'overspent',
        groupIds: [3],
        categoryIds: [],
        createdAt: 2,
      },
    ]);
    expect(parseSavedBudgetViews(null)).toEqual([]);
    expect(parseSavedBudgetViews([1, 2])).toEqual([]);
  });

  it('reads view keys and falls back to every category', () => {
    expect(parseBudgetViewKey('builtin:overspent')).toBe('builtin:overspent');
    expect(parseBudgetViewKey('saved:abc')).toBe('saved:abc');
    expect(parseBudgetViewKey('builtin:nope')).toBe('builtin:all');
    expect(parseBudgetViewKey('saved:')).toBe('builtin:all');
    expect(parseBudgetViewKey(42)).toBe('builtin:all');
  });

  it('a saved view deleted on another device falls back to every category', () => {
    const saved = parseSavedBudgetViews({ v1: { name: 'Bills', groupIds: [1], createdAt: 1 } });
    const found = resolveBudgetView('saved:v1', saved);
    expect(found.view?.name).toBe('Bills');
    expect([...found.filter.groupIds]).toEqual([1]);
    const gone = resolveBudgetView('saved:v2', saved);
    expect(gone.key).toBe('builtin:all');
    expect(gone.view).toBeNull();
    expect(isEverythingView(gone.filter)).toBe(true);
  });
});
