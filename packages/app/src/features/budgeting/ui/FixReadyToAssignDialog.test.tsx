import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { GetMonthlyBudgetRow } from '@budgero/core/browser';
import { FixReadyToAssign } from './FixReadyToAssignDialog';

const mock = vi.hoisted(() => ({ save: vi.fn(), check: vi.fn() }));
vi.mock('@entities/budget/api/useMonthlyBudget', () => ({
  useBatchUpsertAssignments: () => ({ mutateAsync: mock.save, isPending: false }),
  useFutureOverspendingCheck: () => ({ checkOverspending: mock.check }),
}));

const row = (id: number, name: string, amount: number) =>
  ({
    CategoryID: id,
    Category: name,
    CategoryGroupID: 1,
    CategoryGroup: 'Bills',
    Assigned: amount,
    Activity: 0,
    Available: amount,
  }) as GetMonthlyBudgetRow;

async function openDialog(rows = [row(1, 'Rent', 50_000), row(2, 'Fun', 100_000)]) {
  render(
    <FixReadyToAssign
      readyToAssign={-80_000}
      rows={rows}
      month="2026-12"
      budgetId={7}
      localizer={new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })}
    />
  );
  await userEvent.click(screen.getByRole('button', { name: 'Fix it' }));
  return screen.findByRole('dialog');
}

describe('FixReadyToAssign', () => {
  beforeEach(() => {
    mock.save.mockReset().mockResolvedValue(undefined);
    mock.check.mockReset().mockReturnValue([]);
  });

  it('clicks fill the missing amount and save as one batch', async () => {
    const dialog = await openDialog();
    expect(screen.getByTestId('fix-rta-after')).toHaveTextContent('-$80.00');
    await userEvent.click(within(dialog).getByRole('button', { name: /^Rent/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: /^Fun/ }));
    expect(screen.getByTestId('fix-rta-after')).toHaveTextContent('$0.00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Take back $80.00' }));
    expect(mock.save).toHaveBeenCalledTimes(1);
    expect(mock.save).toHaveBeenCalledWith([
      { categoryId: 1, amount: 0, month: '2026-12', budgetId: 7 },
      { categoryId: 2, amount: 70_000, month: '2026-12', budgetId: 7 },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a second click gives the money back, and nothing can be saved', async () => {
    const dialog = await openDialog();
    const rent = within(dialog).getByRole('button', { name: /^Rent/ });
    await userEvent.click(rent);
    await userEvent.click(rent);
    expect(within(dialog).getByRole('button', { name: 'Take back $0.00' })).toBeDisabled();
  });

  it('warns when a later month would go negative, and saves only after confirming', async () => {
    mock.check.mockImplementation((id: number) =>
      id === 1 ? [{ month: '2027-01', currentAvailable: 10_000, projectedAvailable: -40_000 }] : []
    );
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('button', { name: /^Rent/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Take back $50.00' }));
    expect(mock.save).not.toHaveBeenCalled();
    const warning = await screen.findByRole('alertdialog');
    expect(warning).toHaveTextContent('Rent, January 2027');
    await userEvent.click(within(warning).getByRole('button', { name: 'Proceed anyway' }));
    expect(mock.save).toHaveBeenCalledTimes(1);
  });

  it('says so when the categories do not hold enough', async () => {
    const dialog = await openDialog([row(1, 'Rent', 50_000)]);
    expect(dialog).toHaveTextContent('Your categories hold $50.00, which is not enough.');
  });
});
