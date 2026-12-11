import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SavedBudgetView } from '@features/budget-views/lib/budget-views';
import { BUDGET_ACTIVE_VIEW_KEY, BUDGET_VIEWS_KEY, useBudgetViews } from './useBudgetViews';

const synced = vi.hoisted(() => ({
  values: {} as Record<string, Record<string, unknown> | undefined>,
  canWrite: true,
  merges: [] as { scope: string | null; key: string; patch: unknown }[],
  reads: [] as { scope: string | null; key: string }[],
}));

vi.mock('@entities/user/api/useAuth', () => ({
  useProfile: () => ({ data: { id: 'u1' } }),
}));

vi.mock('@shared/lib/synced-state', () => ({
  userScope: (id: string) => `user:${id}`,
  budgetScope: (id: number) => `budget:${id}`,
  useSyncedState: (scope: string | null, key: string) => {
    synced.reads.push({ scope, key });
    return {
      value: scope ? synced.values[`${scope}|${key}`] : undefined,
      loaded: true,
      available: true,
      canWrite: synced.canWrite,
      set: vi.fn(),
      merge: async (patch: unknown) => {
        synced.merges.push({ scope, key, patch });
        return true;
      },
    };
  },
}));

const VIEW: Omit<SavedBudgetView, 'id'> = {
  name: 'Bills',
  condition: 'overspent',
  groupIds: [2],
  categoryIds: [],
  createdAt: 1,
};

describe('useBudgetViews', () => {
  beforeEach(() => {
    synced.values = {};
    synced.canWrite = true;
    synced.merges = [];
    synced.reads = [];
  });

  it('reads views from the budget and the open view from the user', () => {
    synced.values[`budget:4|${BUDGET_VIEWS_KEY}`] = { v1: VIEW };
    synced.values[`user:u1|${BUDGET_ACTIVE_VIEW_KEY}`] = {
      '4': 'saved:v1',
      '5': 'builtin:overspent',
    };
    const { result } = renderHook(() => useBudgetViews(4));
    expect(result.current.saved.map((v) => v.name)).toEqual(['Bills']);
    expect(result.current.activeKey).toBe('saved:v1');
    expect(result.current.filter.condition).toBe('overspent');
    expect([...result.current.filter.groupIds]).toEqual([2]);
  });

  it('reads nothing when disabled (multi-month tables)', () => {
    synced.values[`user:u1|${BUDGET_ACTIVE_VIEW_KEY}`] = { '4': 'builtin:overspent' };
    const { result } = renderHook(() => useBudgetViews(4, false));
    expect(synced.reads.every((r) => r.scope === null)).toBe(true);
    expect(result.current.activeKey).toBe('builtin:all');
  });

  it('picking a view writes only this budget entry; the default removes it', () => {
    const { result } = renderHook(() => useBudgetViews(4));
    act(() => result.current.select('builtin:available'));
    expect(result.current.activeKey).toBe('builtin:available');
    act(() => result.current.select('builtin:all'));
    expect(synced.merges).toEqual([
      {
        scope: 'user:u1',
        key: BUDGET_ACTIVE_VIEW_KEY,
        patch: { set: { '4': 'builtin:available' } },
      },
      { scope: 'user:u1', key: BUDGET_ACTIVE_VIEW_KEY, patch: { remove: ['4'] } },
    ]);
  });

  it('saves a view as one entry of the budget map', async () => {
    const { result } = renderHook(() => useBudgetViews(4));
    await act(async () => {
      await result.current.save({ id: 'v9', ...VIEW, condition: 'available' });
    });
    expect(synced.merges).toEqual([
      {
        scope: 'budget:4',
        key: BUDGET_VIEWS_KEY,
        patch: {
          set: {
            v9: {
              name: 'Bills',
              condition: 'available',
              groupIds: [2],
              categoryIds: [],
              createdAt: 1,
            },
          },
        },
      },
    ]);
  });

  it('deleting the open view goes back to every category', async () => {
    synced.values[`budget:4|${BUDGET_VIEWS_KEY}`] = { v1: VIEW };
    synced.values[`user:u1|${BUDGET_ACTIVE_VIEW_KEY}`] = { '4': 'saved:v1' };
    const { result } = renderHook(() => useBudgetViews(4));
    await act(async () => {
      await result.current.remove('v1');
    });
    expect(result.current.activeKey).toBe('builtin:all');
    expect(synced.merges).toContainEqual({
      scope: 'budget:4',
      key: BUDGET_VIEWS_KEY,
      patch: { remove: ['v1'] },
    });
  });

  it('keeps views and picks for the visit when writes are refused (demo)', async () => {
    synced.canWrite = false;
    const { result } = renderHook(() => useBudgetViews(4));
    await act(async () => {
      await result.current.save({ id: 'v2', ...VIEW });
    });
    act(() => result.current.select('saved:v2'));
    expect(result.current.saved.map((v) => v.id)).toEqual(['v2']);
    expect(result.current.activeKey).toBe('saved:v2');
    expect(synced.merges).toEqual([]);
  });
});
