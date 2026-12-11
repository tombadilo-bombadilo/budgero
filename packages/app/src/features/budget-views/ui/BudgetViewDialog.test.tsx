import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SavedBudgetView } from '@features/budget-views/lib/budget-views';
import { BudgetViewDialog, type BudgetViewGroupOption } from './BudgetViewDialog';

class ResizeObserverMock {
  observe() {}

  unobserve() {}

  disconnect() {}
}

beforeAll(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: ResizeObserverMock,
  });
});

const groups: BudgetViewGroupOption[] = [
  {
    id: 1,
    name: 'Bills',
    categories: [
      { id: 11, name: 'Rent' },
      { id: 12, name: 'Power' },
      { id: 13, name: 'Phone' },
    ],
  },
  { id: 2, name: 'Fun', categories: [{ id: 21, name: 'Games' }] },
];

function setup(view: SavedBudgetView | null = null, initialCondition?: 'available') {
  const onSave = vi.fn();
  const onDelete = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <BudgetViewDialog
      open
      onOpenChange={onOpenChange}
      view={view}
      initialCondition={initialCondition}
      groups={groups}
      onSave={onSave}
      onDelete={onDelete}
    />
  );
  return { onSave, onDelete, onOpenChange };
}

describe('BudgetViewDialog', () => {
  it('saves a new view with a whole group, a single category and a condition', async () => {
    const user = userEvent.setup();
    // Starts from the view open in the table (Money available).
    const { onSave, onOpenChange } = setup(null, 'available');
    expect(screen.getByRole('button', { name: /save view/i })).toBeDisabled();

    await user.type(screen.getByLabelText(/^name$/i), 'Monthly bills');
    await user.click(screen.getByRole('checkbox', { name: /group bills/i }));
    await user.click(screen.getByRole('checkbox', { name: 'Games' }));
    expect(screen.getByRole('combobox')).toHaveTextContent(/money available/i);
    await user.click(screen.getByRole('button', { name: /save view/i }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Monthly bills',
        condition: 'available',
        groupIds: [1],
        categoryIds: [21],
      })
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('unticking one category of a chosen group keeps the others as single picks', async () => {
    const user = userEvent.setup();
    const { onSave } = setup({
      id: 'v1',
      name: 'Bills',
      condition: 'all',
      groupIds: [1],
      categoryIds: [],
      createdAt: 5,
    });
    await user.click(screen.getByRole('checkbox', { name: 'Power' }));
    expect(screen.getByRole('checkbox', { name: /group bills/i })).toHaveAttribute(
      'data-state',
      'indeterminate'
    );
    await user.click(screen.getByRole('button', { name: /save view/i }));
    expect(onSave).toHaveBeenCalledWith({
      id: 'v1',
      name: 'Bills',
      condition: 'all',
      groupIds: [],
      categoryIds: [11, 13],
      createdAt: 5,
    });
  });

  it('asks once more before deleting a view', async () => {
    const user = userEvent.setup();
    const view: SavedBudgetView = {
      id: 'v1',
      name: 'Bills',
      condition: 'all',
      groupIds: [1],
      categoryIds: [],
      createdAt: 5,
    };
    const { onDelete } = setup(view);
    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(onDelete).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /delete this view/i }));
    expect(onDelete).toHaveBeenCalledWith(view);
  });

  it('finds groups and categories by name', async () => {
    const user = userEvent.setup();
    setup();
    await user.type(screen.getByRole('textbox', { name: /find a group or category/i }), 'gam');
    expect(screen.getByRole('checkbox', { name: 'Games' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Rent' })).not.toBeInTheDocument();
  });
});
