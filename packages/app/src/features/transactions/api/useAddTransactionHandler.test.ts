import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAddTransactionHandler, type AddTransferRequest } from './useAddTransactionHandler';

const add = vi.hoisted(() => vi.fn());
const addTransfer = vi.hoisted(() => vi.fn());
vi.mock('@entities/transaction/api/useTransactions', () => ({
  useAddTransaction: () => ({ mutateAsync: add }),
  useAddTransfer: () => ({ mutateAsync: addTransfer }),
}));
vi.mock('@entities/category/api/useCategories', () => ({ useCategories: () => ({ data: [] }) }));
vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (selector: (state: unknown) => unknown) => selector({ selectedBudget: { ID: 4 } }),
}));

const handler = () =>
  renderHook(() => useAddTransactionHandler({ onDialogClose: vi.fn() })).result.current;
const leg = (accountId: number) => ({ categoryId: 0, payee: '', amount: 1000, accountId });
const transfer = (cleared?: boolean): AddTransferRequest => ({
  date: null,
  transferId: 't',
  memo: '',
  labelId: null,
  source: leg(1),
  destination: leg(2),
  cleared,
});

beforeEach(() => {
  add.mockReset().mockResolvedValue(1);
  addTransfer.mockReset().mockResolvedValue({ sourceId: 1, destinationId: 2 });
});

describe('useAddTransactionHandler', () => {
  it('sends cleared only when marked', async () => {
    const { handleAddTransaction } = handler();
    const plain = [null, 1, '', '', 1000, 0, 1, null, null, false, null, undefined, ''] as const;
    await handleAddTransaction(...plain);
    await handleAddTransaction(...plain, true);
    expect(add.mock.calls[0][0]).not.toHaveProperty('cleared');
    expect(add.mock.calls[1][0]).toMatchObject({ cleared: true });
  });

  it('marks both legs of a transfer', async () => {
    const { handleAddTransfer } = handler();
    await handleAddTransfer(transfer());
    await handleAddTransfer(transfer(true));
    expect(addTransfer.mock.calls[0][0].source).not.toHaveProperty('cleared');
    expect(addTransfer.mock.calls[1][0]).toMatchObject({
      source: { cleared: true },
      destination: { cleared: true },
    });
  });
});
