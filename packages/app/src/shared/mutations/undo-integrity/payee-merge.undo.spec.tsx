import { useMergePayees } from '@entities/payee/api/payee-directory';
import { useUndoStore } from '@shared/mutations/UndoStore';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createUndoHarness, resetUndoStore, withoutTimestamps, type UndoHarness } from './harness';

const holder = vi.hoisted(() => ({ runtime: undefined as unknown }));
vi.mock('@shared/runtime/global', () => ({ getRuntime: () => holder.runtime }));
vi.mock('@budgero/ops/runtime', () => ({ getRuntime: () => holder.runtime }));
vi.mock('@shared/runtime/runtime-provider', () => ({
  useRuntime: () => holder.runtime,
  useActiveSpaceId: () => 'space-1',
}));

const TABLES = ['transactions', 'transaction_splits', 'payees'];

describe('merging similar payees', () => {
  let h: UndoHarness;
  const merge = async (merges: { names: string[]; into: string }[]) => {
    const client = new QueryClient();
    const { result } = renderHook(() => useMergePayees(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await act(() =>
      result.current.mutateAsync({ budgetId: h.budgetId, merges, label: 'Merge payees' })
    );
  };

  beforeEach(async () => {
    resetUndoStore();
    h = await createUndoHarness();
    holder.runtime = h.runtime;
    for (const payee of ['Spotify *1234', 'SPOTIFY', 'spotify.com', 'toystore.co', 'Cafe']) {
      await h.run('transactions.add', {
        budgetId: h.budgetId,
        accountId: h.accountId,
        categoryId: h.categoryId,
        date: '2026-09-01',
        outflow: 1000,
        payee,
      });
      await h.run('payees.add', { budgetId: h.budgetId, name: payee });
    }
  });

  it('gives every variant the one name, and one undo brings all of them back', async () => {
    const before = h.dump(TABLES);
    const steps = useUndoStore.getState().past.length;
    // The new name differs from one variant only in case.
    await merge([
      { names: ['SPOTIFY', 'Spotify *1234', 'spotify.com'], into: 'Spotify' },
      { names: ['toystore.co'], into: 'Toystore' },
    ]);
    expect(h.rows('transactions').map((row) => row.Payee)).toEqual([
      'Spotify',
      'Spotify',
      'Spotify',
      'Toystore',
      'Cafe',
    ]);
    expect(
      h.services.payees.getPayeesWithUsage(h.budgetId).filter((p) => /spotify|toy/i.test(p.Name))
    ).toEqual([
      { Name: 'Spotify', UsageCount: 3, Source: 'both' },
      { Name: 'Toystore', UsageCount: 1, Source: 'both' },
    ]);
    expect(useUndoStore.getState().past).toHaveLength(steps + 1);
    const after = h.dump(TABLES);

    await useUndoStore.getState().undo();
    expect(h.dump(TABLES)).toEqual(before);
    await useUndoStore.getState().redo();
    // redo() re-creates the merged payee entries under the same IDs (their timestamps are
    // different, because the redo is at a later time).
    const redone = h.dump(TABLES);
    expect({ ...redone, payees: withoutTimestamps(redone.payees) }).toEqual({
      ...after,
      payees: withoutTimestamps(after.payees),
    });
  });
});
