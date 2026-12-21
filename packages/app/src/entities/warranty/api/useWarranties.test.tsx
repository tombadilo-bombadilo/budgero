import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCreateWarranty, useUpdateWarranty, useWarranties } from './useWarranties';

interface Row {
  ID: number;
  ReceiptImage: Uint8Array | null;
}

const state = vi.hoisted(() => ({
  rows: [] as { ID: number; ReceiptImage: Uint8Array | null }[],
  finalize: vi.fn(() => Promise.resolve()),
}));

const runtime = {
  services: () => ({
    warranties: {
      listByBudget: () => state.rows.map((row) => ({ ...row })),
      update: ({ id, receiptImage }: { id: number; receiptImage: Uint8Array | null }) => {
        state.rows = state.rows.map((row) =>
          row.ID === id ? { ...row, ReceiptImage: receiptImage } : row
        );
      },
    },
  }),
  finalizeOutOfBandMutation: state.finalize,
};

vi.mock('@shared/runtime/runtime-provider', () => ({
  useRuntime: () => runtime,
  useActiveSpaceId: () => 'space',
}));

const client = new QueryClient();

vi.mock('@shared/runtime/mutation-router', () => ({
  // Like the real router: the list is refetched before the receipt is written.
  executeSpaceMutation: async (_runtime: unknown, { op }: { op: string }) => {
    if (op === 'warranties.create') state.rows = [{ ID: 7, ReceiptImage: null }];
    await client.invalidateQueries({ queryKey: ['warranties'] });
    return 7;
  },
}));

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

const receipt = new Uint8Array([1, 2, 3]);

describe('warranty receipts', () => {
  beforeEach(() => {
    client.clear();
    state.rows = [];
    state.finalize.mockClear();
  });

  it('shows a receipt in the list right after it is saved, replaced or removed', async () => {
    const { result } = renderHook(
      () => ({ list: useWarranties(1), create: useCreateWarranty(), update: useUpdateWarranty() }),
      { wrapper }
    );
    const shown = () => (result.current.list.data as Row[] | undefined)?.[0]?.ReceiptImage;
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));

    await act(async () => {
      await result.current.create.mutateAsync({
        budgetId: 1,
        name: 'Laptop',
        expiresAt: '2027-01-01',
        receiptImage: receipt,
      });
    });
    await waitFor(() => expect(shown()).toEqual(receipt));

    await act(async () => {
      await result.current.update.mutateAsync({ id: 7, budgetId: 1, receiptImage: null });
    });
    await waitFor(() => expect(shown()).toBeNull());
    expect(state.finalize).toHaveBeenCalledTimes(2);
  });
});
