import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InlineTransactionRow } from './InlineTransactionRow';
import type { TransactionEditorDirectories } from './transaction-editor-types';

const form = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  /** Called with the form state the submit saw. */
  handleSubmit: vi.fn(),
}));
const toastError = vi.hoisted(() => vi.fn());

const accounts = [
  { ID: 1, Name: 'Checking', Currency: 'USD' },
  { ID: 2, Name: 'Savings', Currency: 'USD' },
  { ID: 3, Name: 'Euro Card', Currency: 'EUR' },
  { ID: 4, Name: 'Old Card', Currency: 'USD', Archived: true },
];

vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock('@features/transactions/api/useAddTransactionHandler', () => ({
  useAddTransactionHandler: () => ({ handleAddTransaction: vi.fn(), handleAddTransfer: vi.fn() }),
}));
// A stateful stand-in for the form hook: React state, a submit that reads the
// state of the render it came from, and the reset of the received amount when
// the accounts change, like the real hook.
vi.mock('@features/transactions/ui/add-transaction/useAddTransactionForm', async () => {
  const React = await import('react');
  return {
    useAddTransactionForm: () => {
      const [state, setState] = React.useState<Record<string, unknown>>({ ...form.state });
      const setter = (key: string) => (value: unknown) =>
        setState((prev) => ({ ...prev, [key]: value }));
      React.useEffect(() => {
        setState((prev) => ({ ...prev, receivedAmount: null }));
      }, [state.transactionType, state.selectedFromAccount, state.selectedToAccount]);
      return {
        form: {
          ...state,
          canSubmit: state.amount != null,
          setTransactionType: setter('transactionType'),
          setFromAccount: setter('selectedFromAccount'),
          setToAccount: setter('selectedToAccount'),
          setAmount: setter('amount'),
          setAmountTouched: vi.fn(),
          setPayee: setter('payee'),
          setMemo: setter('memo'),
          setDate: vi.fn(),
          setTime: setter('transactionTime'),
          transactionTime: state.transactionTime ?? '',
          setCategory: vi.fn(),
          setLabelId: vi.fn(),
          convertedAmount: null,
        },
        accounts,
        categories: [],
        handleSubmit: (addAnother: boolean) => form.handleSubmit(addAnother, { ...state }),
        transferInvolvesOffBudget: false,
        selectedBudget: { ID: 1, DisplayCurrency: 'USD', NumberFormat: '$1,096.56' },
        isSplit: false,
        toggleSplit: vi.fn(),
        splitLines: [],
        setSplitLines: vi.fn(),
        remaining: 0,
        parentSigned: 0,
        receivedAmount: (state.receivedAmount as number | null) ?? null,
        setReceivedAmount: setter('receivedAmount'),
        needsBudgetConversion: false,
        conversionTargetCurrency: null,
        resolvedRate: null,
      };
    },
  };
});
// Commits on Enter (with or without Ctrl) and on blur, like CalculatorInput.
vi.mock('@shared/ui/calculator-cell', () => ({
  CalculatorCell: ({
    onCommit,
    className,
    onEditingChange,
  }: {
    onCommit: (v: number) => void;
    className: string;
    onEditingChange?: (editing: boolean) => void;
  }) => (
    <input
      aria-label={
        className.includes('success')
          ? 'inflow'
          : className.includes('destructive')
            ? 'outflow'
            : 'other'
      }
      onFocus={() => onEditingChange?.(true)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return;
        onCommit(Number((e.target as HTMLInputElement).value));
        onEditingChange?.(false);
      }}
      onBlur={(e) => {
        onCommit(Number(e.target.value));
        onEditingChange?.(false);
      }}
    />
  ),
}));
vi.mock('@features/transactions/ui/cells/CategorySelectCell', () => ({
  CategorySelectCell: () => null,
}));
vi.mock('@features/transactions/ui/cells/LabelSelectCell', () => ({ LabelSelectCell: () => null }));
vi.mock('@features/transactions/ui/cells/PayeeSelectCell', () => ({ PayeeSelectCell: () => null }));
vi.mock('@features/transactions/ui/cells/AccountSelectCell', () => ({
  AccountSelectCell: () => null,
}));
vi.mock('@features/transactions/ui/cells/DatePickerCell', () => ({ DatePickerCell: () => null }));
vi.mock('@features/currencies/ui/ManualRatePrompt', () => ({ ManualRatePrompt: () => null }));
vi.mock('@entities/currency/lib/currency-utils', () => ({
  getExchangeRate: vi.fn(async () => 0.5),
  saveManualRate: vi.fn(),
}));
vi.mock('@features/payees/ui/PayeeCombobox', () => ({
  PayeeCombobox: ({
    transferAccounts,
    onSelectTransfer,
  }: {
    transferAccounts?: { ID: number; Name: string }[];
    onSelectTransfer: (id: number) => void;
  }) => (
    <div>
      {(transferAccounts ?? []).map((account) => (
        <button key={account.ID} type="button" onClick={() => onSelectTransfer(account.ID)}>
          Transfer: {account.Name}
        </button>
      ))}
    </div>
  ),
}));

const directories = {
  accounts: [],
  categories: [],
  categoryGroups: [],
  labels: [],
  payees: [],
  monthlyRows: [],
  readyToAssignAmount: 0,
} as unknown as TransactionEditorDirectories;

function renderRow(overrides: Partial<React.ComponentProps<typeof InlineTransactionRow>> = {}) {
  const props = {
    budgetId: 1,
    accountId: 1,
    hideAccountColumn: true,
    showLabelColumn: false,
    showExchangeRateColumn: false,
    showBalanceColumn: false,
    columnCount: 8,
    editorDirectories: directories,
    onClose: vi.fn(),
    ...overrides,
  };
  const view = render(
    <table>
      <tbody>
        <InlineTransactionRow {...props} />
      </tbody>
    </table>
  );
  return {
    ...props,
    rerender: () =>
      view.rerender(
        <table>
          <tbody>
            <InlineTransactionRow {...props} />
          </tbody>
        </table>
      ),
  };
}

const typeInto = (input: HTMLElement, value: string) => {
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
};

// Ctrl/⌘+Enter in an amount cell commits the cell and asks for a save on the
// same key; the form hook learns the new value one render later.
describe('InlineTransactionRow deferred Ctrl+Enter save', () => {
  beforeEach(() => {
    form.state = { memo: '', payee: '', transactionType: 'outflow', selectedFromAccount: '1' };
    form.handleSubmit.mockReset().mockResolvedValue(undefined);
  });

  it('saves the received amount typed in the cell it was pressed in', async () => {
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: 'Transfer: Euro Card' }));
    typeInto(screen.getByLabelText('outflow'), '5000');
    fireEvent.blur(screen.getByLabelText('outflow'));
    const received = screen.getByLabelText('other');
    typeInto(received, '4600');
    fireEvent.keyDown(received, { key: 'Enter', ctrlKey: true });

    await vi.waitFor(() => expect(form.handleSubmit).toHaveBeenCalledTimes(1));
    expect(form.handleSubmit.mock.calls[0][1]).toMatchObject({
      transactionType: 'transfer',
      selectedFromAccount: '1',
      selectedToAccount: '3',
      amount: 5000,
      receivedAmount: 4600,
    });
  });

  it('saves the amount typed in the cell it was pressed in', async () => {
    renderRow();
    const outflow = screen.getByLabelText('outflow');
    typeInto(outflow, '25000');
    fireEvent.keyDown(outflow, { key: 'Enter', ctrlKey: true });

    await vi.waitFor(() => expect(form.handleSubmit).toHaveBeenCalledTimes(1));
    expect(form.handleSubmit.mock.calls[0][1]).toMatchObject({
      transactionType: 'outflow',
      amount: 25000,
    });
  });
});
