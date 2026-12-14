import { describe, expect, it } from 'vitest';
import {
  parseSavedSearches,
  sameSearchQuery,
  SAVED_SEARCH_NAME_MAX,
  suggestSavedSearchName,
} from './saved-searches';

describe('saved searches', () => {
  it('keeps entries with a name and a query, oldest first', () => {
    expect(
      parseSavedSearches({
        b: { name: 'Groceries', query: 'category:Groceries last 30 days', createdAt: 2 },
        a: { name: ' Uncleared ', query: ' is:uncleared ', createdAt: 1 },
        noQuery: { name: 'x', query: '  ' },
        junk: 3,
      })
    ).toEqual([
      { id: 'a', name: 'Uncleared', query: 'is:uncleared', createdAt: 1 },
      { id: 'b', name: 'Groceries', query: 'category:Groceries last 30 days', createdAt: 2 },
    ]);
    expect(parseSavedSearches(undefined)).toEqual([]);
  });

  it('compares searches without outer or repeated spaces', () => {
    expect(sameSearchQuery(' coffee   last week', 'coffee last week')).toBe(true);
    expect(sameSearchQuery('coffee', 'Coffee')).toBe(false);
  });

  it('suggests the search text as the name, shortened when long', () => {
    expect(suggestSavedSearchName('  rent  ')).toBe('rent');
    const long = suggestSavedSearchName('x'.repeat(100));
    expect(long.length).toBe(SAVED_SEARCH_NAME_MAX);
    expect(long.endsWith('…')).toBe(true);
  });
});
