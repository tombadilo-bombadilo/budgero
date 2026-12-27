import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RegisterDisplayProvider } from '@shared/contexts/RegisterDisplayContext';
import { InlineTransactionRow } from './InlineTransactionRow';
import type { TransactionEditorDirectories } from './transaction-editor-types';

const form = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  handleSubmit: vi.fn(),
}));
const toastError = vi.hoisted(() => vi.fn());

const accounts = [
  { ID: 1, Name: 'Checking', Currency: 'USD' },
  { ID: 2, Name: 'Savings', Currency: 'USD' },
  { ID: 3, Name: 'Euro Card', Currency: 'EUR' },
  { ID: 4, Name: 'Old Card', Currency: 'USD', Archived: true },
  {
    ID: 5,
    Name: 'Car Loan',
    Currency: 'USD',
    OnBudget: true,
    Type: 'loan',
    BalanceNative: -90_000,
    Metadata: '{"linked_category_id":40}',
  },
];

vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock('@entities/category/api/useCategories', () => ({
  useCategories: () => ({ data: [{ ID: 40, Name: 'Car payments' }] }),
}));
vi.mock('@features/transactions/api/useAddTransactionHandler', () => ({
  useAddTransactionHandler: () => ({ handleAddTransaction: vi.fn(), handleAddTransfer: vi.fn() }),
}));
vi.mock('@features/transactions/ui/add-transaction/useAddTransactionForm', () => {
  const setter = (key: string) => (value: unknown) => {
    form.state[key] = value;
  };
  return {
    useAddTransactionForm: () => ({
      form: {
        ...form.state,
        canSubmit: form.state.amount != null,
        setTransactionType: setter('transactionType'),
        setFromAccount: setter('selectedFromAccount'),
        setToAccount: setter('selectedToAccount'),
        setAmount: setter('amount'),
        setAmountTouched: vi.fn(),
        setPayee: setter('payee'),
        setMemo: setter('memo'),
        setDate: vi.fn(),
        setTime: setter('transactionTime'),
        transactionTime: form.state.transactionTime ?? '',
        setCategory: vi.fn(),
        setLabelId: vi.fn(),
        convertedAmount: form.state.convertedAmount ?? null,
      },
      accounts,
      categories: [],
      handleSubmit: form.handleSubmit,
      transferInvolvesOffBudget: false,
      selectedBudget: { ID: 1, DisplayCurrency: 'USD', NumberFormat: '$1,096.56' },
      isSplit: !!form.state.isSplit,
      toggleSplit: () => {
        form.state.isSplit = !form.state.isSplit;
      },
      splitLines: form.state.splitLines ?? [],
      setSplitLines: setter('splitLines'),
      remaining: 0,
      parentSigned: 0,
      receivedAmount: form.state.receivedAmount ?? null,
      setReceivedAmount: setter('receivedAmount'),
      needsBudgetConversion: !!form.state.needsBudgetConversion,
      conversionTargetCurrency: form.state.conversionTargetCurrency ?? null,
      resolvedRate: form.state.resolvedRate ?? null,
    }),
  };
});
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
      onChange={(e) => onCommit(Number(e.target.value))}
      onFocus={() => onEditingChange?.(true)}
      onBlur={() => onEditingChange?.(false)}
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
    columns: ['date', 'memo', 'payee', 'category', 'inflow', 'outflow'] as const,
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

describe('InlineTransactionRow', () => {
  beforeEach(() => {
    form.state = { memo: '', payee: '', transactionType: 'outflow', selectedFromAccount: '1' };
    form.handleSubmit.mockReset().mockResolvedValue(undefined);
    toastError.mockReset();
  });

  it('saves an outflow through the dialog form logic', async () => {
    const row = renderRow();
    fireEvent.change(screen.getByLabelText('outflow'), { target: { value: '25000' } });
    row.rerender();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(form.state).toMatchObject({
      transactionType: 'outflow',
      selectedFromAccount: '1',
      amount: 25000,
    });
    await vi.waitFor(() => expect(form.handleSubmit).toHaveBeenCalledWith(false));
  });

  it('turns a transfer payee plus an inflow into a transfer from the other account', () => {
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: 'Transfer: Savings' }));
    fireEvent.change(screen.getByLabelText('inflow'), { target: { value: '10000' } });
    expect(form.state).toMatchObject({
      transactionType: 'transfer',
      selectedFromAccount: '2',
      selectedToAccount: '1',
      amount: 10000,
    });
  });

  it('keeps a cross-currency outflow transfer inline with an editable received amount', () => {
    const row = renderRow();
    fireEvent.click(screen.getByRole('button', { name: 'Transfer: Euro Card' }));
    fireEvent.change(screen.getByLabelText('outflow'), { target: { value: '5000' } });
    expect(screen.getByText(/Received in Euro Card/)).toBeInTheDocument();
    // Under the Outflow column: the caption spans the leading columns, then Inflow, Outflow.
    expect(screen.getByLabelText('other').closest('td')!.cellIndex).toBe(2);
    fireEvent.change(screen.getByLabelText('other'), { target: { value: '4600' } });
    row.rerender();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(form.state).toMatchObject({
      transactionType: 'transfer',
      selectedFromAccount: '1',
      selectedToAccount: '3',
      amount: 5000,
      receivedAmount: 4600,
    });
    expect(row.onClose).not.toHaveBeenCalled();
  });

  it('estimates what the other account sent for a cross-currency inflow transfer', async () => {
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: 'Transfer: Euro Card' }));
    fireEvent.change(screen.getByLabelText('inflow'), { target: { value: '10000' } });
    expect(screen.getByText(/Sent from Euro Card/)).toBeInTheDocument();
    await vi.waitFor(() =>
      expect(form.state).toMatchObject({
        selectedFromAccount: '3',
        selectedToAccount: '1',
        receivedAmount: 10000,
        amount: 5000,
      })
    );
  });

  it('offers neither the row account nor archived accounts as transfer targets', () => {
    renderRow();
    expect(screen.getByRole('button', { name: 'Transfer: Savings' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Transfer: Checking' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Transfer: Old Card' })).toBeNull();
  });

  it('splits into aligned line rows', () => {
    const row = renderRow();
    fireEvent.click(screen.getByRole('button', { name: 'Split' }));
    row.rerender();
    expect(screen.getAllByTestId('inline-split-line')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Add line' }));
    row.rerender();
    expect(screen.getAllByTestId('inline-split-line')).toHaveLength(3);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove split line' })[0]);
    row.rerender();
    expect(screen.getAllByTestId('inline-split-line')).toHaveLength(2);
  });

  it('shows the loan category read-only on a split line that pays a loan', () => {
    const to = (id: number, transferAccountId: number) => ({
      id: String(id),
      inflow: 0,
      outflow: 10_000,
      transferAccountId,
    });
    form.state = { ...form.state, isSplit: true, splitLines: [to(1, 5), to(2, 2)] };
    renderRow();
    const locked = screen.getAllByTestId('split-transfer-category-locked');
    expect(locked.map((cell) => cell.textContent)).toEqual(['Car payments', 'Transfers']);
  });

  it('keeps every row aligned with Memo and Payee hidden', () => {
    const row = renderRow({ columns: ['date', 'category', 'inflow', 'outflow'] });
    expect(screen.queryByLabelText('Memo')).toBeNull();
    expect(screen.queryByPlaceholderText('Payee')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Split' }));
    row.rerender();
    expect(screen.queryByLabelText('Split memo')).toBeNull();
    const rows = document.querySelectorAll('tbody tr');
    expect(rows.length).toBeGreaterThan(2);
    for (const tr of rows) {
      const span = Array.from(tr.querySelectorAll('td')).reduce((sum, td) => sum + td.colSpan, 0);
      expect(span).toBe(6);
    }
  });

  it('keeps the other amount under its column when the columns are moved', () => {
    const row = renderRow({
      columns: ['outflow', 'inflow', 'date', 'memo', 'payee', 'category', 'balance'],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Transfer: Euro Card' }));
    fireEvent.change(screen.getByLabelText('outflow'), { target: { value: '5000' } });
    // Checkbox, Outflow, Inflow, then the caption in the wide gap after them.
    expect(screen.getByLabelText('other').closest('td')!.cellIndex).toBe(1);
    expect(screen.getByText(/Received in Euro Card/).closest('td')!.cellIndex).toBe(3);
    row.rerender();
    for (const tr of document.querySelectorAll('tbody tr')) {
      const span = Array.from(tr.querySelectorAll('td')).reduce((sum, td) => sum + td.colSpan, 0);
      expect(span).toBe(9);
    }
  });

  it('refuses both an inflow and an outflow', () => {
    const row = renderRow();
    fireEvent.change(screen.getByLabelText('inflow'), { target: { value: '1000' } });
    fireEvent.change(screen.getByLabelText('outflow'), { target: { value: '2000' } });
    row.rerender();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(toastError).toHaveBeenCalled();
    expect(form.handleSubmit).not.toHaveBeenCalled();
  });

  it('Escape closes the row', () => {
    const row = renderRow();
    fireEvent.keyDown(screen.getByLabelText('Memo'), { key: 'Escape' });
    expect(row.onClose).toHaveBeenCalled();
  });

  it('Enter on a button presses the button instead of saving the row', async () => {
    const row = renderRow();
    fireEvent.change(screen.getByLabelText('outflow'), { target: { value: '25000' } });
    row.rerender();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Enter' });
    expect(form.handleSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText('Memo'), { key: 'Enter' });
    await vi.waitFor(() => expect(form.handleSubmit).toHaveBeenCalledTimes(1));
  });

  it('Ctrl+Enter in an amount field saves once the field is committed', async () => {
    const row = renderRow();
    const outflow = screen.getByLabelText('outflow');
    fireEvent.change(outflow, { target: { value: '25000' } });
    row.rerender();
    fireEvent.keyDown(outflow, { key: 'Enter', ctrlKey: true });
    await vi.waitFor(() => expect(form.handleSubmit).toHaveBeenCalledTimes(1));
    expect(form.state.amount).toBe(25000);
  });

  it('a deferred Ctrl+Enter save waits for the edit to end, and any other key cancels it', async () => {
    const row = renderRow();
    const outflow = screen.getByLabelText('outflow');
    fireEvent.focus(outflow);
    fireEvent.change(outflow, { target: { value: '25000' } });
    row.rerender();
    fireEvent.keyDown(outflow, { key: 'Enter', ctrlKey: true });
    expect(form.handleSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(outflow, { key: '1' });
    fireEvent.blur(outflow);
    expect(form.handleSubmit).not.toHaveBeenCalled();

    fireEvent.focus(outflow);
    fireEvent.keyDown(outflow, { key: 'Enter', ctrlKey: true });
    fireEvent.blur(outflow);
    await vi.waitFor(() => expect(form.handleSubmit).toHaveBeenCalledTimes(1));
  });

  it('lets a foreign-currency transaction type its budget-currency amount', () => {
    form.state.needsBudgetConversion = true;
    form.state.conversionTargetCurrency = 'HUF';
    form.state.resolvedRate = 400;
    const row = renderRow({
      accountId: 3,
      columns: ['date', 'memo', 'payee', 'category', 'inflow', 'outflow', 'exchangeRate'],
    });
    expect(screen.getByTestId('inline-budget-rate')).toHaveTextContent('400');
    fireEvent.change(screen.getByLabelText('outflow'), { target: { value: '5000' } });
    expect(screen.getByText(/In budget \(HUF\)/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('other'), { target: { value: '2000000' } });
    row.rerender();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(form.state).toMatchObject({
      transactionType: 'outflow',
      selectedFromAccount: '3',
      amount: 5000,
      receivedAmount: 2000000,
    });
  });

  it('offers a time input only when the register shows times', () => {
    renderRow();
    expect(screen.queryByLabelText('Time (optional)')).not.toBeInTheDocument();
    render(
      <RegisterDisplayProvider
        value={{ compactRows: false, sameDayOrder: 'newest', showTime: true }}
      >
        <table>
          <tbody>
            <InlineTransactionRow
              budgetId={1}
              accountId={1}
              columns={['date', 'memo', 'payee', 'category', 'inflow', 'outflow']}
              editorDirectories={directories}
              onClose={vi.fn()}
            />
          </tbody>
        </table>
      </RegisterDisplayProvider>
    );
    fireEvent.change(screen.getByLabelText('Time (optional)'), { target: { value: '16:20' } });
    expect(form.state.transactionTime).toBe('16:20');
  });
});
