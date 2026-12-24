import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Category } from '@budgero/core/browser';
import { SortCategoriesButton } from './SortCategoriesButton';

const mock = vi.hoisted(() => ({ categories: [] as unknown[], reorder: vi.fn() }));
vi.mock('@entities/category/api/useCategories', () => ({
  useCategories: () => ({ data: mock.categories }),
  useReorderCategories: () => ({ mutateAsync: mock.reorder, isPending: false }),
}));

const category = (ID: number, Name: string, CategoryGroupID = 1): Category => ({
  ID,
  Name,
  Note: '',
  CategoryGroupID,
  BudgetID: 1,
  Position: ID,
});

describe('SortCategoriesButton', () => {
  beforeEach(() => mock.reorder.mockReset().mockResolvedValue(undefined));

  it("saves the group's categories by name, ignoring case and other groups", async () => {
    mock.categories = [
      category(1, 'rent'),
      category(2, 'Car 10'),
      category(3, 'Zoo', 2),
      category(4, 'car 2'),
      category(5, 'Électricité'),
    ];
    const onSorted = vi.fn();
    render(<SortCategoriesButton groupId={1} onSorted={onSorted} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sort categories A–Z' }));
    expect(mock.reorder).toHaveBeenCalledWith(
      expect.objectContaining({ categoryGroupId: 1, orderedCategoryIds: [4, 2, 5, 1] })
    );
    await waitFor(() => expect(onSorted).toHaveBeenCalled());
  });

  it('is disabled when the group is already sorted', () => {
    mock.categories = [category(1, 'A'), category(2, 'B')];
    render(<SortCategoriesButton groupId={1} onSorted={vi.fn()} />);
    expect(screen.getByRole('button')).toBeDisabled();
  });
});
