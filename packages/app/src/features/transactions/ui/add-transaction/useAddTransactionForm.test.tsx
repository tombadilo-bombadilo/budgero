import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asMilli } from '@budgero/core/browser';
import { LabelCombobox } from '@features/labels/ui/LabelCombobox';
import { getLastUsedTransactionStorageKey } from '../../lib/last-used-storage';
import { useAddTransactionForm } from './useAddTransactionForm';
import { AddTransactionForm } from './AddTransactionForm';
import { useReconciledEditConfirmStore } from '../reconciled-edit/reconciled-edit-confirm';
import type { TransactionDetailsSection } from './TransactionDetailsSection';
import type { TransactionSplitSection } from './TransactionSplitSection';

const fixtures = vi.hoisted(() => ({
  spaceId: 'space-a',
  budgetId: 4,
  labelsLoaded: true,
  labelDeleted: false,
  categories: [
    { ID: 1, Name: 'Groceries' },
    { ID: 2, Name: 'Uncategorized' },
  ],
  accounts: [
    { ID: 41, BudgetID: 4, Currency: 'USD', Type: 'checking', OnBudget: true },
    { ID: 42, BudgetID: 4, Currency: 'USD', Type: 'savings', OnBudget: true },
    { ID: 43, BudgetID: 4, Currency: 'EUR', Type: 'checking', OnBudget: true },
    { ID: 44, BudgetID: 4, Currency: 'USD', Type: 'savings', OnBudget: false },
    { ID: 45, BudgetID: 4, Currency: 'USD', Type: 'Cash', OnBudget: true },
    { ID: 51, BudgetID: 5, Currency: 'USD', Type: 'checking', OnBudget: true },
  ],
  labels: [{ ID: 8, BudgetID: 4, Name: 'Budget A label', Color: '#22AA44', UsageCount: 0 }],
}));

vi.mock('@shared/runtime/runtime-provider', () => ({ useActiveSpaceId: () => fixtures.spaceId }));
// Off by default; the reconciled-account tests give account 41 a reconcile.
const guard = vi.hoisted(() => ({ reconciledAt: null as string | null, merge: vi.fn() }));
vi.mock('@shared/runtime/global', () => ({
  getRuntime: () =>
    guard.reconciledAt
      ? {
          services: () => ({
            accounts: {
              getAccount: (id: number) =>
                id === 41
                  ? { ID: 41, Name: 'Everyday', BudgetID: 4, ReconciledAt: guard.reconciledAt }
                  : null,
            },
          }),
        }
      : null,
}));
vi.mock('@shared/lib/synced-state', () => ({
  budgetScope: (id: number) => `budget:${id}`,
  mergeSyncedState: guard.merge,
}));
vi.mock('@shared/hooks/useConnectivity', () => ({ useConnectivity: () => ({}) }));
vi.mock('@entities/currency/lib/currency-utils', () => ({
  formatNativeAmount: (amount: number) => (amount / 1000).toFixed(2),
}));
vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (selector: (state: unknown) => unknown) =>
    selector({
      selectedBudget: { ID: fixtures.budgetId, DisplayCurrency: 'USD' },
      globalLocalizer: new Intl.NumberFormat('en-US'),
    }),
  buildCurrencyLocalizer: () => null,
}));
vi.mock('@entities/category/api/useCategories', () => ({
  useCategories: () => ({ data: fixtures.categories, isLoading: false }),
}));
vi.mock('@entities/account/api/useActiveAccounts', () => ({
  useActiveAccounts: (budgetId: number) => ({
    data: fixtures.accounts.filter((account) => account.BudgetID === budgetId),
    isLoading: false,
  }),
}));
vi.mock('@entities/label/api/useLabels', () => ({
  useLabels: (budgetId: number) => ({
    labels:
      fixtures.labelsLoaded && !fixtures.labelDeleted
        ? fixtures.labels.filter((label) => label.BudgetID === budgetId)
        : [],
    isSuccess: fixtures.labelsLoaded,
  }),
}));
vi.mock('@entities/transaction/api/useTransactions', () => ({
  useDeleteTransaction: () => ({}),
  useUpsertSplits: () => ({}),
}));
vi.mock('./useAutofillIntegration', () => ({
  useAutofillIntegration: () => ({
    autofillAppliedFields: new Set(),
    autofillAppliedSuggestions: [],
    resetAutofillSession: vi.fn(),
    logAutofillApplications: vi.fn(),
  }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@features/currencies/ui/ManualRatePrompt', () => ({ ManualRatePrompt: () => null }));
vi.mock('@features/account-management/ui/AddAccountDialog', () => ({
  AddAccountDialog: () => null,
}));
vi.mock('@entities/recurring/api/useRecurringTransactions', () => ({
  useCreateRecurringTransaction: () => ({ isPending: false }),
}));
vi.mock('./TransactionFormHeader', () => ({ TransactionFormHeader: () => null }));
vi.mock('./RecurringOptionsSection', () => ({ RecurringOptionsSection: () => null }));
vi.mock('../form/DuplicateTransactionHint', () => ({ DuplicateTransactionHint: () => null }));
vi.mock('./TransactionDetailsSection', () => ({
  TransactionDetailsSection: (props: React.ComponentProps<typeof TransactionDetailsSection>) => (
    <>
      <input
        aria-label="Payee"
        value={props.payee}
        onChange={(event) => props.onPayeeChange(event.target.value)}
      />
      <input
        aria-label="Memo"
        value={props.memo}
        onChange={(event) => props.onMemoChange(event.target.value)}
      />
      <LabelCombobox
        budgetId={props.budgetId}
        value={props.selectedLabelId}
        onChange={props.onLabelChange}
      />
    </>
  ),
}));
vi.mock('./TransactionSplitSection', () => ({
  TransactionSplitSection: (props: React.ComponentProps<typeof TransactionSplitSection>) => (
    <button type="button" onClick={props.onToggleSplit}>
      {props.isSplit ? 'Split transaction' : 'Single transaction'}
    </button>
  ),
}));

function openForm(budgetId: number, selectedAccountId?: number) {
  fixtures.budgetId = budgetId;
  const save = vi.fn().mockResolvedValue(101);
  const view = renderHook(() =>
    useAddTransactionForm({
      budgetId,
      selectedAccountId,
      onAddTransaction: save,
      onAddTransfer: vi.fn(),
      onCancel: vi.fn(),
    })
  );
  return { ...view, save };
}

function remember(budgetId: number, fields: object) {
  localStorage.setItem(
    getLastUsedTransactionStorageKey(fixtures.spaceId, budgetId)!,
    JSON.stringify({ outflow: fields })
  );
}

beforeEach(() => {
  fixtures.spaceId = 'space-a';
  fixtures.labelsLoaded = true;
  fixtures.labelDeleted = false;
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('add transaction defaults', () => {
  it('resets an open form, including its draft and splits, on budget and space changes', () => {
    remember(4, { payee: 'Cafe A', category: 'Groceries', accountId: '41', labelId: 8 });
    fixtures.budgetId = 4;
    const props = { onAddTransaction: vi.fn(), onAddTransfer: vi.fn(), onCancel: vi.fn() };
    const view = render(<AddTransactionForm budgetId={4} selectedAccountId={41} {...props} />);
    expect(screen.getByRole('textbox', { name: 'Payee' })).toHaveValue('Cafe A');
    expect(screen.getByRole('combobox')).toHaveTextContent('Budget A label');
    fireEvent.change(screen.getByRole('textbox', { name: 'Memo' }), {
      target: { value: 'Draft in A' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Single transaction' }));
    expect(screen.getByRole('button', { name: 'Split transaction' })).toBeInTheDocument();

    fixtures.budgetId = 5;
    view.rerender(<AddTransactionForm budgetId={5} selectedAccountId={51} {...props} />);
    expect(screen.getByRole('textbox', { name: 'Payee' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Memo' })).toHaveValue('');
    expect(screen.getByRole('combobox')).toHaveTextContent('No label');
    expect(screen.getByRole('button', { name: 'Single transaction' })).toBeInTheDocument();

    fixtures.budgetId = 4;
    view.rerender(<AddTransactionForm budgetId={4} selectedAccountId={41} {...props} />);
    expect(screen.getByRole('textbox', { name: 'Payee' })).toHaveValue('Cafe A');
    fixtures.spaceId = 'space-b';
    view.rerender(<AddTransactionForm budgetId={4} selectedAccountId={41} {...props} />);
    expect(screen.getByRole('textbox', { name: 'Payee' })).toHaveValue('');
    expect(screen.getByRole('combobox')).toHaveTextContent('No label');
  });

  it('saves a labeled expense in A, then saves in B with no foreign defaults or hidden label', async () => {
    const a = openForm(4, 41);
    act(() => {
      a.result.current.form.setPayee('Cafe A');
      a.result.current.form.setCategory('Groceries');
      a.result.current.form.setLabelId(8);
      a.result.current.form.setAmount(asMilli(1000));
    });
    await act(async () => {
      await a.result.current.handleSubmit();
    });
    expect(a.save.mock.calls[0][7]).toBe(8);
    a.unmount();

    const b = openForm(5, 51);
    expect(b.result.current.form.payee).toBe('');
    expect(b.result.current.form.selectedCategory).toBe('');
    expect(b.result.current.form.selectedLabelId).toBeNull();
    act(() => {
      b.result.current.form.setCategory('Groceries');
      b.result.current.form.setAmount(asMilli(2000));
    });
    await act(async () => {
      await b.result.current.handleSubmit();
    });
    expect(b.save.mock.calls[0][6]).toBe(51);
    expect(b.save.mock.calls[0][7]).toBeNull();
    b.unmount();

    const restored = openForm(4);
    expect(restored.result.current.form).toMatchObject({
      payee: 'Cafe A',
      selectedCategory: 'Groceries',
      selectedLabelId: 8,
      selectedFromAccount: '41',
    });
  });

  it.each([8, 999])(
    'discards a foreign or deleted label (%s) before submitting',
    async (labelId) => {
      remember(5, { payee: 'Cafe B', category: 'Groceries', accountId: '51', labelId });
      const b = openForm(5, 51);
      expect(b.result.current.form.selectedLabelId).toBeNull();
      act(() => b.result.current.form.setAmount(asMilli(1000)));
      await act(async () => {
        await b.result.current.handleSubmit();
      });
      expect(b.save.mock.calls[0][7]).toBeNull();
    }
  );

  it('waits for labels to load before restoring a valid remembered label', () => {
    remember(4, { category: 'Groceries', accountId: '41', labelId: 8 });
    fixtures.labelsLoaded = false;
    const form = openForm(4, 41);
    expect(form.result.current.form.selectedLabelId).toBeNull();
    fixtures.labelsLoaded = true;
    form.rerender();
    expect(form.result.current.form.selectedLabelId).toBe(8);
  });

  it('does not restore an account or category that is no longer available', () => {
    remember(5, { category: 'Deleted category', accountId: '41', labelId: null });
    const form = openForm(5);
    expect(form.result.current.form.selectedCategory).toBe('');
    expect(form.result.current.form.selectedFromAccount).toBe('');
  });

  it('clears a label deleted while the form is open', () => {
    remember(4, { category: 'Groceries', accountId: '41', labelId: 8 });
    const form = openForm(4, 41);
    expect(form.result.current.form.selectedLabelId).toBe(8);
    fixtures.labelDeleted = true;
    form.rerender();
    expect(form.result.current.form.selectedLabelId).toBeNull();
  });

  it('keeps an explicitly preselected account ahead of the remembered account', () => {
    remember(4, { category: 'Groceries', accountId: '41', labelId: 8 });
    const form = openForm(4, 42);
    expect(form.result.current.form.selectedFromAccount).toBe('42');
  });
});

describe('adding from an account page', () => {
  const rememberBoth = () =>
    localStorage.setItem(
      getLastUsedTransactionStorageKey(fixtures.spaceId, 4)!,
      JSON.stringify({ outflow: { accountId: '41' }, inflow: { accountId: '42' } })
    );
  const open = (keepSelectedAccount: boolean) => {
    fixtures.budgetId = 4;
    rememberBoth();
    const view = renderHook(() =>
      useAddTransactionForm({
        budgetId: 4,
        selectedAccountId: 41,
        keepSelectedAccount,
        onAddTransaction: vi.fn(),
        onAddTransfer: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    act(() => view.result.current.form.setTransactionType('inflow'));
    return view.result.current.form.selectedFromAccount;
  };

  it("keeps the page's account when the type changes", () => {
    expect(open(true)).toBe('41');
  });

  it("uses the type's last account elsewhere", () => {
    expect(open(false)).toBe('42');
  });
});

describe('cleared at entry', () => {
  const CLEARED_ARG = 13;

  const fill = (form: ReturnType<typeof openForm>) =>
    act(() => {
      form.result.current.form.setCategory('Groceries');
      form.result.current.form.setAmount(asMilli(1000));
    });

  it('saves uncleared by default, and cleared once per mark', async () => {
    const form = openForm(4, 41);
    fill(form);
    await act(() => form.result.current.handleSubmit(true));
    expect(form.save.mock.calls[0][CLEARED_ARG]).toBeUndefined();

    fill(form);
    act(() => form.result.current.form.setCleared(true));
    await act(() => form.result.current.handleSubmit(true));
    expect(form.save.mock.calls[1][CLEARED_ARG]).toBe(true);
    // The next one starts uncleared.
    expect(form.result.current.form.cleared).toBe(false);
  });

  it('starts cleared in a Cash account, and can be switched off', async () => {
    const form = openForm(4, 45);
    fill(form);
    expect(form.result.current.form.cleared).toBe(true);
    await act(() => form.result.current.handleSubmit(true));
    expect(form.save.mock.calls[0][CLEARED_ARG]).toBe(true);

    fill(form);
    act(() => form.result.current.form.setCleared(false));
    await act(() => form.result.current.handleSubmit(true));
    expect(form.save.mock.calls[1][CLEARED_ARG]).toBe(false);

    // The account decides until the user does.
    act(() => form.result.current.form.setFromAccount('41'));
    expect(form.result.current.form.cleared).toBe(false);
  });

  it('marks a split transaction too', async () => {
    const form = openForm(4, 41);
    fill(form);
    act(() => {
      form.result.current.form.setCleared(true);
      form.result.current.setIsSplit(true);
      form.result.current.setSplitLines([
        { id: 'a', categoryId: 1, inflow: asMilli(0), outflow: asMilli(400) },
        { id: 'b', categoryId: 2, inflow: asMilli(0), outflow: asMilli(600) },
      ] as never);
    });
    await act(() => form.result.current.handleSubmit());
    expect(form.save.mock.calls[0][CLEARED_ARG]).toBe(true);
  });

  it('marks a transfer', async () => {
    fixtures.budgetId = 4;
    const onAddTransfer = vi.fn().mockResolvedValue({ sourceId: 1, destinationId: 2 });
    const view = renderHook(() =>
      useAddTransactionForm({
        budgetId: 4,
        selectedAccountId: 41,
        onAddTransaction: vi.fn(),
        onAddTransfer,
        onCancel: vi.fn(),
      })
    );
    act(() => {
      view.result.current.form.setTransactionType('transfer');
      view.result.current.form.setToAccount('42');
      view.result.current.form.setAmount(asMilli(1000));
      view.result.current.form.setCleared(true);
    });
    await act(() => view.result.current.handleSubmit());
    expect(onAddTransfer).toHaveBeenCalledWith(expect.objectContaining({ cleared: true }));
  });
});

describe('split lines the form refuses', () => {
  const line = (id: string, fields: object) => ({
    id,
    inflow: asMilli(0),
    outflow: asMilli(500),
    ...fields,
  });

  async function submitSplit(lines: object[]) {
    const form = openForm(4, 41);
    act(() => {
      form.result.current.form.setAmount(asMilli(1000));
      form.result.current.setIsSplit(true);
      form.result.current.setSplitLines(lines as never);
    });
    await act(async () => {
      await form.result.current.handleSubmit();
    });
    return form;
  }

  it('saves a line that transfers to another account', async () => {
    const form = await submitSplit([
      line('a', { categoryId: 1 }),
      line('b', { transferAccountId: 42 }),
    ]);
    expect(form.save).toHaveBeenCalledTimes(1);
    expect(form.save.mock.calls[0][11]).toEqual([
      expect.objectContaining({ categoryId: 1, transferAccountId: null }),
      expect.objectContaining({ categoryId: null, transferAccountId: 42 }),
    ]);
  });

  it('drops a stale category on a transfer between on-budget accounts instead of refusing', async () => {
    const form = await submitSplit([
      line('a', { categoryId: 1 }),
      line('b', { categoryId: 1, transferAccountId: 42 }),
    ]);
    expect(form.save.mock.calls[0][11][1]).toMatchObject({
      categoryId: null,
      transferAccountId: 42,
    });
  });

  it('keeps the category of a line to an off-budget account', async () => {
    const form = await submitSplit([
      line('a', { categoryId: 1 }),
      line('b', { categoryId: 1, transferAccountId: 44 }),
    ]);
    expect(form.save.mock.calls[0][11][1]).toMatchObject({ categoryId: 1, transferAccountId: 44 });
  });

  it('a line to another currency needs the received amount, and saves it', async () => {
    const missing = await submitSplit([
      line('a', { categoryId: 1 }),
      line('b', { transferAccountId: 43 }),
    ]);
    expect(missing.save).not.toHaveBeenCalled();
    const form = await submitSplit([
      line('a', { categoryId: 1 }),
      line('b', { transferAccountId: 43, receivedAmount: asMilli(450), receivedAuto: false }),
    ]);
    expect(form.save.mock.calls[0][11][1]).toMatchObject({
      categoryId: null,
      transferAccountId: 43,
      receivedAmount: 450,
    });
    // An estimate (not typed) is checked but not sent: the mirror converts as usual.
    const estimated = await submitSplit([
      line('a', { categoryId: 1 }),
      line('b', { transferAccountId: 43, receivedAmount: asMilli(450) }),
    ]);
    expect(estimated.save.mock.calls[0][11][1]).not.toHaveProperty('receivedAmount');
  });

  it("refuses a line that transfers to the transaction's own account", async () => {
    const form = await submitSplit([
      line('a', { categoryId: 1 }),
      line('b', { transferAccountId: 41 }),
    ]);
    expect(form.save).not.toHaveBeenCalled();
  });
});

describe('add transaction keyboard entry', () => {
  const ADD_ANOTHER_ARG = 9;

  const renderForm = (
    extra: Pick<React.ComponentProps<typeof AddTransactionForm>, 'registerEscapeHandler'> = {}
  ) => {
    remember(4, { payee: 'Cafe A', category: 'Groceries', accountId: '41' });
    fixtures.budgetId = 4;
    const onAddTransaction = vi.fn().mockResolvedValue(101);
    const onCancel = vi.fn();
    render(
      <AddTransactionForm
        budgetId={4}
        selectedAccountId={41}
        onAddTransaction={onAddTransaction}
        onAddTransfer={vi.fn()}
        onCancel={onCancel}
        {...extra}
      />
    );
    return { onAddTransaction, onCancel };
  };
  const memo = () => screen.getByRole('textbox', { name: 'Memo' });

  it('saves and closes with Ctrl+Enter, and with Enter in a text field', async () => {
    const { onAddTransaction } = renderForm();

    fireEvent.keyDown(memo(), { key: 'Enter', ctrlKey: true });
    await vi.waitFor(() => expect(onAddTransaction).toHaveBeenCalledTimes(1));
    expect(onAddTransaction.mock.calls[0][ADD_ANOTHER_ARG]).toBe(false);

    fireEvent.keyDown(memo(), { key: 'Enter' });
    await vi.waitFor(() => expect(onAddTransaction).toHaveBeenCalledTimes(2));
  });

  it('saves and starts the next one with Ctrl+Shift+Enter, confirming what was saved', async () => {
    const { onAddTransaction } = renderForm();

    fireEvent.keyDown(memo(), { key: 'Enter', ctrlKey: true, shiftKey: true });

    await vi.waitFor(() => expect(onAddTransaction).toHaveBeenCalledTimes(1));
    expect(onAddTransaction.mock.calls[0][ADD_ANOTHER_ARG]).toBe(true);
    expect(await screen.findByTestId('last-saved')).toHaveTextContent(/Saved: .*Groceries.*Cafe A/);
  });

  it('leaves Enter on a button to the button', () => {
    const { onAddTransaction } = renderForm();

    fireEvent.keyDown(screen.getByRole('button', { name: 'Single transaction' }), {
      key: 'Enter',
    });

    expect(onAddTransaction).not.toHaveBeenCalled();
  });

  it('picks the kind with Alt + 1/2/3', () => {
    renderForm();

    fireEvent.keyDown(memo(), { key: '2', code: 'Digit2', altKey: true });
    expect(screen.getByTestId('add-transaction-submit')).toHaveTextContent('Add Income');
    fireEvent.keyDown(memo(), { key: '3', code: 'Digit3', altKey: true });
    expect(screen.getByTestId('add-transaction-submit')).toHaveTextContent('Add Transfer');
    fireEvent.keyDown(memo(), { key: '1', code: 'Digit1', altKey: true });
    expect(screen.getByTestId('add-transaction-submit')).toHaveTextContent('Add Expense');
  });

  it('asks before Escape throws a started transaction away', async () => {
    let escape: ((event: KeyboardEvent) => void) | null = null;
    const { onCancel } = renderForm({
      registerEscapeHandler: (handler) => {
        escape = handler;
      },
    });
    const pressEscape = () => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      act(() => escape?.(event));
      return event;
    };

    expect(pressEscape().defaultPrevented).toBe(false);

    fireEvent.change(memo(), { target: { value: 'Lunch' } });
    expect(pressEscape().defaultPrevented).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));

    expect(onCancel).toHaveBeenCalled();
  });
});

describe('adding before the last reconcile', () => {
  beforeEach(() => {
    guard.reconciledAt = new Date('2026-06-10T12:00:00').toISOString();
    guard.merge.mockReset().mockResolvedValue(true);
    useReconciledEditConfirmStore.setState({ pending: null });
  });
  afterEach(() => {
    guard.reconciledAt = null;
  });

  const fill = (form: ReturnType<typeof openForm>, date: Date) =>
    act(() => {
      form.result.current.form.setCategory('Groceries');
      form.result.current.form.setAmount(asMilli(1000));
      form.result.current.form.setDate(date);
    });

  it('asks first, naming the account; cancel adds nothing, confirm adds it', async () => {
    const form = openForm(4, 41);
    fill(form, new Date(2026, 5, 1));

    let submit: Promise<void>;
    act(() => {
      submit = form.result.current.handleSubmit();
    });
    await vi.waitFor(() =>
      expect(useReconciledEditConfirmStore.getState().pending).toMatchObject({
        kind: 'history',
        action: 'add',
        accounts: [expect.objectContaining({ Name: 'Everyday' })],
      })
    );
    await act(async () => {
      useReconciledEditConfirmStore.getState().settle(false);
      await submit;
    });
    expect(form.save).not.toHaveBeenCalled();

    act(() => {
      submit = form.result.current.handleSubmit();
    });
    await vi.waitFor(() => expect(useReconciledEditConfirmStore.getState().pending).not.toBeNull());
    await act(async () => {
      useReconciledEditConfirmStore.getState().settle(true);
      await submit;
    });
    expect(form.save).toHaveBeenCalledTimes(1);
    expect(guard.merge).toHaveBeenCalledWith('budget:4', 'reconcileStale', {
      set: { '41': guard.reconciledAt },
    });
  });

  it('adds without asking on or after the reconcile day', async () => {
    const form = openForm(4, 41);
    fill(form, new Date(2026, 5, 10));
    await act(async () => {
      await form.result.current.handleSubmit();
    });
    expect(useReconciledEditConfirmStore.getState().pending).toBeNull();
    expect(form.save).toHaveBeenCalledTimes(1);
  });
});
