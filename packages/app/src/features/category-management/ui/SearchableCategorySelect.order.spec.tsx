import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { Category, CategoryGroup } from '@budgero/core/browser';
import { SearchableCategorySelect } from './SearchableCategorySelect';

vi.mock('@shared/runtime/runtime-provider', () => ({ useActiveSpaceId: () => 'space-a' }));
vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (selector: (state: unknown) => unknown) =>
    selector({ selectedBudget: { ID: 4 }, globalLocalizer: new Intl.NumberFormat('en-US') }),
}));
vi.mock('@shared/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@entities/category/api/useCategories', () => ({
  useCategories: () => ({ data: undefined, isLoading: false }),
  useCategoryGroups: () => ({ data: undefined, isLoading: false }),
  useAddCategory: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('@entities/budget/api/useMonthlyBudget', () => ({
  useMonthlyBudget: () => ({ data: undefined }),
  useReadyToAssign: () => ({ data: undefined }),
}));
vi.mock('@features/category-management/ui/CreateCategoryDialog', () => ({
  CreateCategoryDialog: () => null,
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}

    unobserve() {}

    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);

it('lists groups and categories in the Planning order they arrive in, not by name', () => {
  render(
    <SearchableCategorySelect
      budgetId={4}
      selectedCategoryId={0}
      onCategorySelect={() => {}}
      categoryGroups={
        [
          { ID: 20, Name: 'Needs' },
          { ID: 10, Name: 'Fun' },
        ] as CategoryGroup[]
      }
      categories={
        [
          { ID: 3, Name: 'Travel', CategoryGroupID: 10 },
          { ID: 4, Name: 'Books', CategoryGroupID: 10 },
          { ID: 1, Name: 'Rent', CategoryGroupID: 20 },
          { ID: 2, Name: 'Groceries', CategoryGroupID: 20 },
        ] as Category[]
      }
      monthlyRows={[]}
      defaultOpen
    />
  );
  const names = screen.getAllByRole('option').map((el) => el.textContent);
  const order = ['Rent', 'Groceries', 'Travel', 'Books'];
  expect(names.map((name) => order.find((known) => name?.includes(known)))).toEqual(order);
});
