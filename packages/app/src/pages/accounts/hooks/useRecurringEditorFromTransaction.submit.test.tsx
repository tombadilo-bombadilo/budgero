import { act, renderHook } from '@testing-library/react';
import { toast } from 'sonner';
import type { RecurringTransactionEditorSubmit } from '@features/recurring/ui/RecurringTransactionEditor';
import { useRecurringEditorFromTransaction } from './useRecurringEditorFromTransaction';

const create = vi.hoisted(() => vi.fn());

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@shared/runtime/runtime-provider', () => ({ useRuntime: () => ({}) }));
vi.mock('@entities/recurring/api/useRecurringTransactions', () => ({
  useCreateRecurringTransaction: () => ({ mutateAsync: create, isPending: false }),
}));

const values = {
  accountId: 3,
  toAccountId: null,
  categoryId: 9,
  splits: null,
  name: 'Rent',
  memo: 'flat',
  amount: 120_000,
  direction: 'outflow',
  schedule: { startDate: '2026-09-01', intervalUnit: 'month', intervalCount: 1 },
  notifyDaysBefore: 2,
  active: true,
} as unknown as RecurringTransactionEditorSubmit;

beforeEach(() => {
  create.mockReset().mockResolvedValue(undefined);
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

function setup(budgetId = 42) {
  const { result } = renderHook(() => useRecurringEditorFromTransaction({ budgetId }));
  act(() => result.current.setOpen(true));
  return result;
}

describe('useRecurringEditorFromTransaction submit', () => {
  it('creates the template and closes the editor', async () => {
    const result = setup();
    await act(() => result.current.handleSubmit(values));
    expect(create).toHaveBeenCalledWith({ budgetId: 42, ...values });
    expect(toast.success).toHaveBeenCalledWith('Recurring transaction created', {
      description: 'We will remind you when it is almost due.',
    });
    expect(result.current.open).toBe(false);
  });

  it.each([
    [{ accountId: null }, 'Select an account'],
    [{ toAccountId: 3 }, 'Pick two different accounts for a transfer'],
    [{ categoryId: null }, 'Select a category'],
    [{ amount: 0 }, 'Enter a valid amount'],
    [{ amount: Number.NaN }, 'Enter a valid amount'],
  ])('refuses %o with "%s"', async (patch, message) => {
    const result = setup();
    await act(() =>
      result.current.handleSubmit({ ...values, ...patch } as RecurringTransactionEditorSubmit)
    );
    expect(toast.error).toHaveBeenCalledWith(message);
    expect(create).not.toHaveBeenCalled();
    expect(result.current.open).toBe(true);
  });

  it('accepts a transfer or split lines without a category', async () => {
    const result = setup();
    await act(() => result.current.handleSubmit({ ...values, categoryId: null, toAccountId: 4 }));
    await act(() =>
      result.current.handleSubmit({
        ...values,
        categoryId: null,
        splits: [{}] as RecurringTransactionEditorSubmit['splits'],
      })
    );
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('does nothing without a budget', async () => {
    const result = setup(0);
    await act(() => result.current.handleSubmit(values));
    expect(create).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('reports a failed save and keeps the editor open', async () => {
    create.mockRejectedValue(new Error('disk full'));
    const result = setup();
    await act(() => result.current.handleSubmit(values));
    expect(toast.error).toHaveBeenCalledWith('Unable to save recurring transaction', {
      description: 'disk full',
    });
    expect(result.current.open).toBe(true);
  });
});
