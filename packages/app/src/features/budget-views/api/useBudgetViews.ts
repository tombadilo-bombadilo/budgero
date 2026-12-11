import { useCallback, useMemo, useState } from 'react';
import { useProfile } from '@entities/user/api/useAuth';
import { budgetScope, userScope, useSyncedState } from '@shared/lib/synced-state';
import {
  DEFAULT_BUDGET_VIEW_KEY,
  parseBudgetViewKey,
  parseSavedBudgetViews,
  resolveBudgetView,
  storedBudgetView,
  type BudgetViewFilter,
  type BudgetViewKey,
  type SavedBudgetView,
} from '@features/budget-views/lib/budget-views';

/**
 * Synced state key (budget scope): the budget's saved views, a map
 * `{ <view id>: { name, condition, groupIds, categoryIds, createdAt } }`.
 * Merged entry by entry, so views saved on two devices are both kept.
 */
export const BUDGET_VIEWS_KEY = 'budgetViews';

/**
 * Synced state key (user scope): the view each budget has open, a map
 * `{ <budget id>: <view key> }`. The default view has no entry.
 */
export const BUDGET_ACTIVE_VIEW_KEY = 'budgetActiveView';

type StoredMap = Record<string, unknown>;

export interface BudgetViews {
  /** Views saved in this budget, oldest first. */
  saved: SavedBudgetView[];
  activeKey: BudgetViewKey;
  /** The open view, or null for a built-in one. */
  activeView: SavedBudgetView | null;
  filter: BudgetViewFilter;
  select: (key: BudgetViewKey) => void;
  /** Adds or replaces a view; resolves once the write was sent (or kept locally). */
  save: (view: SavedBudgetView) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

/**
 * The budget's saved views and the one open in the table. Views are shared by
 * everyone in the budget; which view is open is the signed-in user's own
 * choice, synced to their devices. Changes show at once and are kept for the
 * visit when a write is refused (demo, signed out). `enabled` false (tables
 * that show every category, like the multi-month view) reads nothing.
 */
export function useBudgetViews(budgetId: number, enabled = true): BudgetViews {
  const { data: profile } = useProfile();
  const userId = profile?.id ?? null;
  const active = enabled && budgetId > 0;

  const viewsState = useSyncedState<StoredMap>(
    active ? budgetScope(budgetId) : null,
    BUDGET_VIEWS_KEY,
    { cache: true }
  );
  const activeState = useSyncedState<StoredMap>(
    active && userId ? userScope(userId) : null,
    BUDGET_ACTIVE_VIEW_KEY,
    { cache: true }
  );

  // Edits a refused write could not store, kept for this visit.
  const [localViews, setLocalViews] = useState<{
    budgetId: number;
    set: Record<string, unknown>;
    removed: string[];
  }>({ budgetId, set: {}, removed: [] });
  const [localKey, setLocalKey] = useState<{
    budgetId: number;
    base: BudgetViewKey;
    key: BudgetViewKey;
  } | null>(null);

  const saved = useMemo(() => {
    const merged: StoredMap = { ...(viewsState.value ?? {}) };
    if (localViews.budgetId === budgetId) {
      Object.assign(merged, localViews.set);
      for (const id of localViews.removed) delete merged[id];
    }
    return parseSavedBudgetViews(merged);
  }, [viewsState.value, localViews, budgetId]);

  const storedKey = parseBudgetViewKey(activeState.value?.[String(budgetId)]);
  // A pick shows until the store moves off what it held when it was made.
  const pickedKey =
    localKey && localKey.budgetId === budgetId && localKey.base === storedKey
      ? localKey.key
      : storedKey;

  const resolved = useMemo(() => resolveBudgetView(pickedKey, saved), [pickedKey, saved]);

  const { merge: mergeActive, canWrite: canWriteActive } = activeState;
  const select = useCallback(
    (key: BudgetViewKey) => {
      setLocalKey({ budgetId, base: storedKey, key });
      if (!canWriteActive || budgetId <= 0) return;
      const entry = String(budgetId);
      void mergeActive(
        key === DEFAULT_BUDGET_VIEW_KEY ? { remove: [entry] } : { set: { [entry]: key } }
      ).catch(() => {
        /* the pick stays for this visit */
      });
    },
    [budgetId, storedKey, mergeActive, canWriteActive]
  );

  const { merge: mergeViews, canWrite: canWriteViews } = viewsState;
  const save = useCallback(
    async (view: SavedBudgetView) => {
      const stored = storedBudgetView(view);
      const sent = canWriteViews
        ? await mergeViews({ set: { [view.id]: stored } }).catch(() => false)
        : false;
      setLocalViews((prev) => {
        const base = prev.budgetId === budgetId ? prev : { budgetId, set: {}, removed: [] };
        const set = { ...base.set };
        if (sent) delete set[view.id];
        else set[view.id] = stored;
        return { budgetId, set, removed: base.removed.filter((id) => id !== view.id) };
      });
    },
    [budgetId, mergeViews, canWriteViews]
  );

  const remove = useCallback(
    async (id: string) => {
      if (pickedKey === `saved:${id}`) select(DEFAULT_BUDGET_VIEW_KEY);
      const sent = canWriteViews ? await mergeViews({ remove: [id] }).catch(() => false) : false;
      setLocalViews((prev) => {
        const base = prev.budgetId === budgetId ? prev : { budgetId, set: {}, removed: [] };
        const set = { ...base.set };
        delete set[id];
        return { budgetId, set, removed: sent ? base.removed : [...base.removed, id] };
      });
    },
    [budgetId, mergeViews, canWriteViews, pickedKey, select]
  );

  return useMemo(
    () => ({
      saved,
      activeKey: resolved.key,
      activeView: resolved.view,
      filter: resolved.filter,
      select,
      save,
      remove,
    }),
    [saved, resolved, select, save, remove]
  );
}
