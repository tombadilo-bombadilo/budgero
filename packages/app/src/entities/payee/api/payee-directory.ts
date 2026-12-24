import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import { useRuntime, useActiveSpaceId } from '@shared/runtime/runtime-provider';
import { executeSpaceMutation } from '@shared/runtime/mutation-router';
import { applyOpInvalidations, resolveSpaceKey } from '@shared/lib/query-utils';
import { runUndoGroup } from '@shared/mutations/UndoStore';
import type { PayeeListItem } from '@budgero/core/browser';

export function usePayeeDirectory(budgetId: number | null | undefined) {
  const runtime = useRuntime();
  const spaceId = useActiveSpaceId();
  const spaceKey = resolveSpaceKey(spaceId);

  return useQuery<PayeeListItem[]>({
    queryKey: ['payeeDirectory', spaceKey, budgetId],
    enabled: Boolean(spaceId) && Boolean(budgetId),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!spaceId || !budgetId) {
        return [];
      }
      const services = runtime.services();
      return services.payees.getPayeesWithUsage(budgetId);
    },
  });
}

export function useAddPayee() {
  const runtime = useRuntime();

  return useMutation<void, Error, { budgetId: number; name: string }>({
    mutationFn: async ({ budgetId, name }) => {
      await executeSpaceMutation<void>(runtime, {
        op: 'payees.add',
        payload: { budgetId, name },
        meta: { label: 'useAddPayee' },
      });
    },
  });
}

export function useRenamePayee() {
  const runtime = useRuntime();

  return useMutation<void, Error, { budgetId: number; oldName: string; newName: string }>({
    mutationFn: async ({ budgetId, oldName, newName }) => {
      await executeSpaceMutation<void>(runtime, {
        op: 'payees.rename',
        payload: { budgetId, oldName, newName },
        meta: { label: 'useRenamePayee' },
      });
    },
  });
}

export interface PayeeMerge {
  /** Existing payee names; ones equal to `into` are left as they are. */
  names: string[];
  into: string;
}

/** Renames several payees into one name each, as one undo step named `label`. */
export function useMergePayees() {
  const runtime = useRuntime();
  const queryClient = useQueryClient();

  return useMutation<void, Error, { budgetId: number; merges: PayeeMerge[]; label: string }>({
    mutationFn: async ({ budgetId, merges, label }) => {
      try {
        await runUndoGroup(label, async () => {
          for (const { names, into } of merges) {
            for (const oldName of names) {
              if (oldName === into) continue;
              await executeSpaceMutation<void>(runtime, {
                op: 'payees.rename',
                payload: { budgetId, oldName, newName: into },
                meta: { label: 'useMergePayees', skipInvalidate: true },
              });
            }
          }
        });
      } finally {
        // Once for the whole batch, also after a failure undid part of it.
        applyOpInvalidations(queryClient, 'payees.rename');
      }
    },
  });
}

export function useDeletePayee() {
  const runtime = useRuntime();

  return useMutation<void, Error, { budgetId: number; name: string }>({
    mutationFn: async ({ budgetId, name }) => {
      await executeSpaceMutation<void>(runtime, {
        op: 'payees.delete',
        payload: { budgetId, name },
        meta: { label: 'useDeletePayee' },
      });
    },
  });
}

/** Deletes a selection of payees as one mutation (and one undo step). */
export function useDeletePayees() {
  const runtime = useRuntime();

  return useMutation<void, Error, { budgetId: number; names: string[] }>({
    mutationFn: async ({ budgetId, names }) => {
      await executeSpaceMutation<void>(runtime, {
        op: 'payees.deleteMany',
        payload: { budgetId, names },
        meta: { label: 'useDeletePayees' },
      });
    },
  });
}
