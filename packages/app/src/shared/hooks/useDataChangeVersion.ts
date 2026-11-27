import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/**
 * Query roots that only hold report results or report definitions: their
 * invalidation says nothing about budget data, so it doesn't count.
 */
const REPORT_ROOTS = new Set(['reports', 'dashboardWidgetData']);

/** Bursts of invalidations (one edit touches several roots) count once. */
const COALESCE_MS = 50;

/**
 * A number that goes up whenever budget data changed: every local mutation
 * and every applied remote op invalidates its TanStack queries, so an
 * `invalidate` on any non-report query is the app-wide "data changed" signal.
 *
 * Report screens run SQL outside TanStack Query (the DuckDB snapshot), so
 * nothing re-ran them after an edit: a relabel showed up only after a reload.
 * They re-run when this changes; the snapshot itself rebuilds only if SQLite
 * really changed.
 */
export function useDataChangeVersion(): number {
  const queryClient = useQueryClient();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'invalidate') return;
      const root = Array.isArray(event.query.queryKey) ? event.query.queryKey[0] : undefined;
      if (typeof root === 'string' && REPORT_ROOTS.has(root)) return;
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        setVersion((v) => v + 1);
      }, COALESCE_MS);
    });
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [queryClient]);

  return version;
}
