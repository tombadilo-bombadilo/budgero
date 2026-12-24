import { describe, expect, it } from 'vitest';

import { categorySearchScore, isCategoryVisibleInPicker } from './category-picker-options';

describe('isCategoryVisibleInPicker', () => {
  it('hides the system Transfers category by default', () => {
    expect(isCategoryVisibleInPicker('Transfers')).toBe(false);
    expect(isCategoryVisibleInPicker('Groceries')).toBe(true);
  });

  it('includes Transfers when an off-budget transfer opts in', () => {
    expect(isCategoryVisibleInPicker('Transfers', true)).toBe(true);
  });
});

describe('categorySearchScore', () => {
  it('matches the category name, then the group name, then both together', () => {
    expect(categorySearchScore('fuel', 'Fuel', 'Car')).toBe(1);
    expect(categorySearchScore('car', 'Fuel', 'Car')).toBe(0.5);
    expect(categorySearchScore('car fu', 'Fuel', 'Car')).toBe(0.5);
    expect(categorySearchScore('rent', 'Fuel', 'Car')).toBe(0);
  });

  it('does not match a word across the category and group names', () => {
    expect(categorySearchScore('lca', 'Fuel', 'Car')).toBe(0);
  });

  it('matches everything for an empty search', () => {
    expect(categorySearchScore('  ', 'Fuel', 'Car')).toBe(1);
  });
});
