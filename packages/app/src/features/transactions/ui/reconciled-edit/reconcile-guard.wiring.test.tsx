import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDeleteSelected } from '../../api/useDeleteSelected';
import { useTransactionCellCommit } from '../../api/useTransactionCellCommit';
import { useReconciledEditConfirmStore } from './reconciled-edit-confirm';
import { ReconciledEditConfirmHost } from './ReconciledEditConfirmHost';

const reconciledAt = new Date('2026-06-10T12:00:00').toISOString();

const mocks = vi.hoisted(() => ({
  deleteBatch: vi.fn(),
  updateColumn: vi.fn(),
  merge: vi.fn(),
  rows: {} as Record<number, { ID: number; AccountID: number; Date: string; Reconciled: boolean }>,
}));

vi.mock('@shared/runtime/global', () => ({
  getRuntime: () => ({
    services: () => ({
      accounts: {
        getAccount: (id: number) =>
          id === 1 ? { ID: 1, Name: 'Checking', BudgetID: 7, ReconciledAt: reconciledAt } : null,
      },
      transactions: {
        reconciledRowsUnlockedByEdit: () => [],
        getTransactionByID: (id: number) => mocks.rows[id],
        getTransactionsForDelete: (ids: number[]) => ids.map((id) => mocks.rows[id]),
      },
    }),
  }),
}));
vi.mock('@shared/lib/synced-state', () => ({
  budgetScope: (id: number) => `budget:${id}`,
  mergeSyncedState: mocks.merge,
}));
vi.mock('@entities/transaction/api/useTransactions', () => ({
  useDeleteTransactions: () => ({ mutateAsync: mocks.deleteBatch, isPending: false }),
  useUpdateTransactionColumn: () => ({ mutate: mocks.updateColumn, mutateAsync: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe('reconciled balance questions in the register', () => {
  beforeEach(() => {
    mocks.deleteBatch.mockReset().mockResolvedValue(undefined);
    mocks.updateColumn.mockReset();
    mocks.merge.mockReset().mockResolvedValue(true);
    mocks.rows = {
      100: { ID: 100, AccountID: 1, Date: '2026-06-05', Reconciled: true },
      101: { ID: 101, AccountID: 1, Date: '2026-06-12', Reconciled: false },
    };
    useReconciledEditConfirmStore.setState({ pending: null });
  });

  it('deleting a reconciled transaction asks, naming the account; cancel keeps it', async () => {
    const user = userEvent.setup();
    render(<ReconciledEditConfirmHost />);
    const { result } = renderHook(() => useDeleteSelected());

    let done: Promise<void>;
    act(() => {
      done = result.current.deleteRows([100]);
    });
    expect(await screen.findByText('Change the reconciled balance of Checking?')).toBeVisible();
    expect(screen.getByText(/you'll need to reconcile Checking again/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => done);
    expect(mocks.deleteBatch).not.toHaveBeenCalled();
    expect(mocks.merge).not.toHaveBeenCalled();

    act(() => {
      done = result.current.deleteRows([100]);
    });
    await user.click(await screen.findByRole('button', { name: 'Delete anyway' }));
    await act(async () => done);
    expect(mocks.deleteBatch).toHaveBeenCalledWith({ transactionIds: [100] });
    // The account page then says to reconcile again.
    expect(mocks.merge).toHaveBeenCalledWith('budget:7', 'reconcileStale', {
      set: { '1': reconciledAt },
    });
  });

  it('deleting an open transaction does not ask', async () => {
    const { result } = renderHook(() => useDeleteSelected());
    await act(async () => result.current.deleteRows([101]));
    expect(useReconciledEditConfirmStore.getState().pending).toBeNull();
    expect(mocks.deleteBatch).toHaveBeenCalledWith({ transactionIds: [101] });
  });

  it('moving a date across the reconcile day asks first', async () => {
    const { result } = renderHook(() => useTransactionCellCommit());

    // Open row moved before the reconcile day.
    let patch: unknown;
    act(() => {
      patch = result.current.mutate(101, 'Date', '2026-06-01', { accountId: 1 });
    });
    expect(patch).toBeNull();
    expect(useReconciledEditConfirmStore.getState().pending).toMatchObject({
      kind: 'history',
      action: 'edit',
      accounts: [expect.objectContaining({ Name: 'Checking' })],
    });
    await act(async () => useReconciledEditConfirmStore.getState().settle(false));
    expect(mocks.updateColumn).not.toHaveBeenCalled();

    // Reconciled row moved after it: confirmed, it saves.
    act(() => {
      result.current.mutate(100, 'Date', '2026-06-20', { accountId: 1 });
    });
    await act(async () => useReconciledEditConfirmStore.getState().settle(true));
    expect(mocks.updateColumn).toHaveBeenCalledWith(
      expect.objectContaining({ transactionId: 100, column: 'Date', value: '2026-06-20' }),
      undefined
    );

    // A move that stays on one side saves straight away.
    mocks.updateColumn.mockClear();
    act(() => {
      patch = result.current.mutate(101, 'Date', '2026-06-25', { accountId: 1 });
    });
    expect(patch).toEqual({ Date: '2026-06-25' });
    expect(useReconciledEditConfirmStore.getState().pending).toBeNull();
    expect(mocks.updateColumn).toHaveBeenCalledTimes(1);
  });
});
