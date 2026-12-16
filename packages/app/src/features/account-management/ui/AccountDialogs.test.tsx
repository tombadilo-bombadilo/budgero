import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { Account } from '@budgero/core/browser';
import { useUiStore } from '@shared/store/useUiStore';
import { AddAccountDialog } from './AddAccountDialog';
import { EditAccountDialog } from './EditAccountDialog';

const mocks = vi.hoisted(() => ({
  addAccount: vi.fn(),
  editAccount: vi.fn(),
}));

vi.mock('@entities/account/api/useAccounts', () => ({
  useAddAccount: () => ({ mutateAsync: mocks.addAccount, isPending: false }),
  useEditAccount: () => ({ mutate: mocks.editAccount, isPending: false }),
  useDeleteAccount: () => ({ mutate: vi.fn(), isPending: false }),
  useSetAccountArchived: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@entities/transaction/api/queries', () => ({
  useAccountTransactionSummary: () => ({
    data: { TransactionCount: 0, TransferTransactionCount: 0 },
    isLoading: false,
  }),
}));

vi.mock('@features/currencies/ui/CurrencySelector', () => ({
  CurrencySelector: ({ value, kind }: { value: string; kind: string }) => (
    <div data-testid="currency-selector">{`${value}:${kind}`}</div>
  ),
}));

vi.mock('./ArchiveAccountDialog', () => ({ ArchiveAccountDialog: () => null }));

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
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  mocks.addAccount.mockReset().mockResolvedValue({ ID: 0 });
  mocks.editAccount.mockReset();
  useUiStore.setState({
    selectedBudget: { ID: 3, DisplayCurrency: 'EUR' } as never,
    globalLocalizer: new Intl.NumberFormat('en-US', { style: 'currency', currency: 'EUR' }),
  });
});

async function pickType(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('combobox'));
  await user.click(screen.getByRole('option', { name }));
}

function optionNames() {
  return within(screen.getByRole('listbox'))
    .getAllByRole('option')
    .map((o) => o.textContent);
}

describe('AddAccountDialog', () => {
  async function openDialog() {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AddAccountDialog />
      </MemoryRouter>
    );
    await user.click(screen.getByTestId('add-account-trigger'));
    return user;
  }

  it('shows the empty form and asks for a type before submitting', async () => {
    const user = await openDialog();
    const modal = screen.getByTestId('add-account-modal');
    expect(within(modal).getByText('Add New Account')).toBeInTheDocument();
    expect(screen.getByTestId('account-name-input')).toHaveAttribute(
      'placeholder',
      'Enter account name'
    );
    expect(screen.getByText('Account Name')).toBeInTheDocument();
    expect(screen.getByText('Account Type')).toBeInTheDocument();
    expect(screen.getByTestId('account-type-select')).toHaveTextContent('Select account type');
    expect(screen.getByText('Showing account types that can affect your budget')).toBeVisible();
    expect(screen.getByTestId('currency-selector')).toHaveTextContent('EUR:fiat');
    expect(screen.getByText('Starting Balance')).toBeInTheDocument();
    expect(screen.queryByTestId('add-account-submit')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add Account' }));
    expect(screen.getByText('Please select an account type first')).toBeInTheDocument();
  });

  it('selects a type in a phone sheet without losing the account draft', async () => {
    vi.stubGlobal('innerWidth', 390);
    try {
      await openDialog();
      const name = screen.getByTestId('account-name-input');
      fireEvent.change(name, { target: { value: 'Travel' } });
      fireEvent.click(screen.getByTestId('account-type-select'));
      const picker = await screen.findByRole('dialog', { name: 'Account Type' });
      expect(picker).toHaveAttribute('data-vaul-drawer');
      fireEvent.click(within(picker).getByRole('button', { name: 'Savings' }));
      await waitFor(() => expect(picker).not.toBeInTheDocument());
      expect(screen.getByTestId('account-name-input')).toHaveValue('Travel');
      expect(screen.getByTestId('account-type-select')).toHaveTextContent('Savings');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lists the on-budget account types', async () => {
    const user = await openDialog();
    await user.click(screen.getByRole('combobox'));
    expect(optionNames()).toEqual(['Checking', 'Savings', 'Cash', 'Credit', 'Loan', 'Crypto']);
  });

  it('creates a plain account', async () => {
    const user = await openDialog();
    await user.type(screen.getByTestId('account-name-input'), 'Main');
    await pickType(user, 'Checking');
    await user.click(screen.getByTestId('add-account-submit'));
    expect(mocks.addAccount).toHaveBeenCalledWith({
      name: 'Main',
      budget_id: 3,
      type: 'Checking',
      currency: 'EUR',
      balance: 0,
      metadata: undefined,
      on_budget: true,
    });
  });

  it('shows card liability fields for Credit', async () => {
    const user = await openDialog();
    await pickType(user, 'Credit');
    expect(screen.getByText('Liability details')).toBeInTheDocument();
    expect(screen.getByText('Original Debt')).toBeInTheDocument();
    expect(screen.getByText('Interest % (APR)')).toBeInTheDocument();
    expect(screen.getByText('Minimum Monthly Payment')).toBeInTheDocument();
    expect(screen.queryByText('Start Date')).not.toBeInTheDocument();
    expect(screen.queryByText('Target Payoff Date (optional)')).not.toBeInTheDocument();
    expect(screen.getByText('Paid So Far (optional)')).toBeInTheDocument();
  });

  it('switches to crypto defaults for Crypto', async () => {
    const user = await openDialog();
    await pickType(user, 'Crypto');
    expect(screen.getByTestId('currency-selector')).toHaveTextContent('BTC:crypto');
    expect(screen.getByText('Showing account types for net worth tracking')).toBeVisible();
  });
});

const account = {
  ID: 9,
  Name: 'Home loan',
  Type: 'Mortgage',
  Currency: 'EUR',
  OnBudget: false,
  BalanceNative: -200_000_000,
  Metadata: JSON.stringify({ liability: true, debt_total: 250_000_000, interest_rate_annual: 4 }),
} as unknown as Account;

describe('EditAccountDialog', () => {
  async function openDialog(selected: Account) {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <EditAccountDialog selectedAccount={selected} budgetId={3} />
      </MemoryRouter>
    );
    await user.click(screen.getByRole('button'));
    return user;
  }

  it('prefills the form and shows liability fields', async () => {
    await openDialog(account);
    expect(await screen.findByDisplayValue('Home loan')).toHaveAttribute(
      'placeholder',
      'Enter account name'
    );
    expect(screen.getByText('Edit Account')).toBeInTheDocument();
    expect(screen.getByText('Account Type')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveTextContent('Mortgage');
    expect(screen.getByText('Liability details')).toBeInTheDocument();
    expect(screen.getByText('Original Debt')).toBeInTheDocument();
    expect(screen.getByText('Interest % (APR)')).toBeInTheDocument();
    expect(screen.getByText('Min. Monthly Payment (calculated)')).toBeInTheDocument();
    expect(screen.getByText('Start Date')).toBeInTheDocument();
    expect(screen.getByText('Target Payoff Date (optional)')).toBeInTheDocument();
    expect(screen.getByTestId('currency-selector')).toHaveTextContent('EUR:fiat');
    expect(screen.queryByText('Showing account types for net worth tracking')).toBeNull();
  });

  it('lists the off-budget account types', async () => {
    const user = await openDialog(account);
    await user.click(screen.getByRole('combobox'));
    expect(optionNames()).toEqual([
      'Credit',
      'Loan',
      'Mortgage',
      'Real Estate',
      'Other Asset',
      'Investment',
      'Retirement',
      'Crypto',
    ]);
  });

  it('saves the edited name', async () => {
    const plain = {
      ...account,
      Type: 'Savings',
      OnBudget: true,
      Metadata: undefined,
    } as unknown as Account;
    const user = await openDialog(plain);
    const input = await screen.findByDisplayValue('Home loan');
    await user.clear(input);
    await user.type(input, 'Rainy day');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(mocks.editAccount).toHaveBeenCalledTimes(1);
    expect(mocks.editAccount.mock.calls[0][0]).toEqual({
      id: 9,
      name: 'Rainy day',
      type: 'Savings',
      currency: 'EUR',
      budget_id: 3,
      oldCurrency: 'EUR',
      metadata: undefined,
      onBudget: true,
    });
  });

  it('asks for a type before applying', async () => {
    const user = await openDialog({ ...account, Type: '', Metadata: undefined } as Account);
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(screen.getByText('Please select an account type first')).toBeInTheDocument();
    expect(mocks.editAccount).not.toHaveBeenCalled();
  });
});
