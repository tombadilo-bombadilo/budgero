import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRuntime } from '@shared/runtime/runtime-provider';
import { executeSpaceMutation } from '@shared/runtime/mutation-router';
import { useSpaceQuery } from '@shared/api/useSpaceQuery';
import type { Warranty, CreateWarrantyInput, UpdateWarrantyInput } from '@budgero/core/browser';

const WARRANTIES_QUERY_KEY = 'warranties';

export function useWarranties(budgetId: number) {
  return useSpaceQuery<Warranty[]>({
    key: [WARRANTIES_QUERY_KEY, budgetId],
    enabled: budgetId > 0,
    queryFn: (services) => services.warranties.listByBudget(budgetId),
  });
}

/**
 * Writes a receipt straight to the open budget: binary blobs can't be
 * serialized for the sync transport, so it syncs through the encrypted DB
 * snapshot. The mutation before it already refetched the list without the
 * receipt, so the list is refreshed here.
 */
function useSaveReceipt() {
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  return async (id: number, receiptImage: Uint8Array | null) => {
    runtime.services().warranties.update({ id, receiptImage });
    void queryClient.invalidateQueries({ queryKey: [WARRANTIES_QUERY_KEY] });
    await runtime.finalizeOutOfBandMutation({ uploadSnapshot: true });
  };
}

export function useCreateWarranty() {
  const runtime = useRuntime();
  const saveReceipt = useSaveReceipt();
  return useMutation<number, Error, CreateWarrantyInput>({
    mutationFn: async (input) => {
      // The receipt can't travel in the sync payload (see useSaveReceipt).
      const { receiptImage, ...syncPayload } = input;
      const result = await executeSpaceMutation<number>(runtime, {
        op: 'warranties.create',
        payload: syncPayload,
        meta: { label: 'useCreateWarranty' },
      });
      if (receiptImage) {
        await saveReceipt(result, receiptImage);
      }
      return result;
    },
  });
}

export function useUpdateWarranty() {
  const runtime = useRuntime();
  const saveReceipt = useSaveReceipt();
  return useMutation<void, Error, UpdateWarrantyInput & { budgetId: number }>({
    mutationFn: async ({ budgetId: _budgetId, ...input }) => {
      // Strip receiptImage from the sync payload (see useSaveReceipt).
      const { receiptImage, ...syncPayload } = input;
      await executeSpaceMutation<void>(runtime, {
        op: 'warranties.update',
        payload: syncPayload,
        meta: { label: 'useUpdateWarranty' },
      });
      if (receiptImage !== undefined) {
        await saveReceipt(input.id, receiptImage);
      }
    },
  });
}

export function useDeleteWarranty() {
  const runtime = useRuntime();
  return useMutation<void, Error, { id: number; budgetId: number }>({
    mutationFn: async ({ id }) => {
      await executeSpaceMutation<void>(runtime, {
        op: 'warranties.delete',
        payload: { id },
        meta: { label: 'useDeleteWarranty' },
      });
    },
  });
}
