import { useCallback, useMemo, useState } from 'react';
import { budgetScope, useSyncedState } from '@shared/lib/synced-state';
import {
  parseSavedSearches,
  storedSavedSearch,
  type SavedSearch,
} from '@features/transactions/lib/saved-searches';

/**
 * Synced state key (budget scope): the budget's saved transaction searches,
 * a map `{ <id>: { name, query, createdAt } }`. Merged entry by entry, so
 * searches saved on two devices are both kept.
 */
export const SAVED_SEARCHES_KEY = 'transactionSavedSearches';

type StoredMap = Record<string, unknown>;

/**
 * The budget's saved searches, shared by everyone in the budget and shown in
 * all its registers. Changes show at once and are kept for the visit when a
 * write is refused (demo, signed out).
 */
export function useSavedSearches(budgetId: number | null | undefined) {
  const id = budgetId && budgetId > 0 ? budgetId : null;
  const state = useSyncedState<StoredMap>(id ? budgetScope(id) : null, SAVED_SEARCHES_KEY, {
    cache: true,
  });

  const [local, setLocal] = useState<{
    budgetId: number | null;
    set: Record<string, unknown>;
    removed: string[];
  }>({ budgetId: id, set: {}, removed: [] });

  const searches = useMemo(() => {
    const merged: StoredMap = { ...(state.value ?? {}) };
    if (local.budgetId === id) {
      Object.assign(merged, local.set);
      for (const key of local.removed) delete merged[key];
    }
    return parseSavedSearches(merged);
  }, [state.value, local, id]);

  const { merge, canWrite } = state;

  const save = useCallback(
    async (search: SavedSearch) => {
      const stored = storedSavedSearch(search);
      const sent = canWrite
        ? await merge({ set: { [search.id]: stored } }).catch(() => false)
        : false;
      setLocal((prev) => {
        const base = prev.budgetId === id ? prev : { budgetId: id, set: {}, removed: [] };
        const set = { ...base.set };
        if (sent) delete set[search.id];
        else set[search.id] = stored;
        return { budgetId: id, set, removed: base.removed.filter((k) => k !== search.id) };
      });
    },
    [id, merge, canWrite]
  );

  const remove = useCallback(
    async (searchId: string) => {
      const sent = canWrite ? await merge({ remove: [searchId] }).catch(() => false) : false;
      setLocal((prev) => {
        const base = prev.budgetId === id ? prev : { budgetId: id, set: {}, removed: [] };
        const set = { ...base.set };
        delete set[searchId];
        return { budgetId: id, set, removed: sent ? base.removed : [...base.removed, searchId] };
      });
    },
    [id, merge, canWrite]
  );

  return { searches, save, remove };
}
