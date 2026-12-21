import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Account } from '@budgero/core/browser';
import { AccountNote } from './AccountNote';

const mocks = vi.hoisted(() => ({ editAccount: vi.fn() }));

vi.mock('@entities/account/api/useAccounts', () => ({
  useEditAccount: () => ({ mutate: mocks.editAccount, isPending: false }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const account = (metadata?: Account['Metadata']) =>
  ({
    ID: 4,
    Name: 'Checking',
    Type: 'Checking',
    Currency: 'EUR',
    BudgetID: 1,
    BalanceNative: 0,
    OnBudget: true,
    Metadata: metadata,
  }) as Account;

afterEach(() => mocks.editAccount.mockReset());

describe('AccountNote', () => {
  it('adds a note and keeps the other metadata', async () => {
    render(<AccountNote account={account('{"linked_category_id":9}')} budgetId={1} />);
    await userEvent.click(screen.getByTestId('account-note-add'));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Account note' }),
      'Rent goes out here'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));

    expect(mocks.editAccount).toHaveBeenCalledTimes(1);
    expect(mocks.editAccount.mock.calls[0][0]).toMatchObject({
      id: 4,
      name: 'Checking',
      type: 'Checking',
      currency: 'EUR',
      oldCurrency: 'EUR',
      budget_id: 1,
      onBudget: true,
      metadata: { linked_category_id: 9, note: 'Rent goes out here' },
    });
  });

  it('shows a saved note, and Escape leaves it unchanged', async () => {
    render(<AccountNote account={account({ note: 'Line one\nLine two' })} budgetId={1} />);
    const note = screen.getByTestId('account-note');
    expect(note).toHaveTextContent('Line one');
    await userEvent.click(note);
    const box = screen.getByRole('textbox', { name: 'Account note' });
    await userEvent.type(box, ' extra{Escape}');
    expect(mocks.editAccount).not.toHaveBeenCalled();
    expect(screen.getByTestId('account-note')).toHaveTextContent('Line two');
  });

  it('saves nothing when the text did not change', async () => {
    render(<AccountNote account={account({ note: 'Same' })} budgetId={1} />);
    await userEvent.click(screen.getByTestId('account-note'));
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(mocks.editAccount).not.toHaveBeenCalled();
  });
});
