import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { getTodayISO } from '@shared/lib/date-utils';
import { useAllTransactionsAnalytics } from '@entities/transaction/api/queries';
import {
  useProjectedTransactions,
  useRecurringTemplates,
} from '@entities/recurring/api/useRecurringTransactions';

export const ACTIVITY_INCLUDE_SCHEDULED_TRANSACTIONS_KEY =
  'budget-activity-include-scheduled-transactions';
export const ACTIVITY_INCLUDE_RECURRENT_TRANSACTIONS_KEY =
  'budget-activity-include-recurrent-transactions';

const CHANGE_EVENT = 'budgero:activity-visibility-change';

function subscribe(callback: () => void): () => void {
  const handleStorage = (event: StorageEvent) => {
    if (
      event.key === ACTIVITY_INCLUDE_SCHEDULED_TRANSACTIONS_KEY ||
      event.key === ACTIVITY_INCLUDE_RECURRENT_TRANSACTIONS_KEY ||
      event.key === null
    ) {
      callback();
    }
  };
  window.addEventListener('storage', handleStorage);
  window.addEventListener(CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener(CHANGE_EVENT, callback);
  };
}

function readStoredToggle(key: string): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

function writeStoredToggle(key: string, next: boolean): void {
  try {
    localStorage.setItem(key, String(next));
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function monthBounds(monthKey: string): { fromDate: string; toDate: string } {
  const [year, month] = monthKey.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    fromDate: `${monthKey}-01`,
    toDate: `${monthKey}-${String(lastDay).padStart(2, '0')}`,
  };
}

/**
 * Shared persisted visibility toggles for scheduled and recurrent
 * transactions in the Budget Activity column and Spending Chart.
 */
export function useActivityVisibilityOptions() {
  const includeScheduledTransactions = useSyncExternalStore(
    subscribe,
    () => readStoredToggle(ACTIVITY_INCLUDE_SCHEDULED_TRANSACTIONS_KEY),
    () => true
  );
  const includeRecurrentTransactions = useSyncExternalStore(
    subscribe,
    () => readStoredToggle(ACTIVITY_INCLUDE_RECURRENT_TRANSACTIONS_KEY),
    () => true
  );

  const setIncludeScheduledTransactions = useCallback((next: boolean) => {
    writeStoredToggle(ACTIVITY_INCLUDE_SCHEDULED_TRANSACTIONS_KEY, next);
  }, []);

  const setIncludeRecurrentTransactions = useCallback((next: boolean) => {
    writeStoredToggle(ACTIVITY_INCLUDE_RECURRENT_TRANSACTIONS_KEY, next);
  }, []);

  return {
    includeScheduledTransactions,
    setIncludeScheduledTransactions,
    includeRecurrentTransactions,
    setIncludeRecurrentTransactions,
  };
}

/**
 * Per-category activity adjustments for `currentMonth` based on the Activity
 * visibility toggles (subtracts future scheduled rows when disabled; adds
 * future projected recurring rows — including split lines — when enabled).
 */
export function useActivityDeltas(
  budgetId: number,
  currentMonth: string,
  includeScheduledTransactions: boolean,
  includeRecurrentTransactions: boolean
): Map<number, number> {
  const { fromDate, toDate } = useMemo(() => monthBounds(currentMonth), [currentMonth]);
  const today = getTodayISO();

  const { data: allTransactions = [] } = useAllTransactionsAnalytics(budgetId);
  const { data: projectedTransactions = [] } = useProjectedTransactions(budgetId, {
    fromDate,
    toDate,
  });
  const { data: recurringTemplates = [] } = useRecurringTemplates(budgetId, true);

  return useMemo(() => {
    const deltas = new Map<number, number>();
    const addDelta = (categoryId: number | null | undefined, amount: number) => {
      if (categoryId == null || amount === 0) return;
      deltas.set(categoryId, (deltas.get(categoryId) ?? 0) + amount);
    };

    if (!includeScheduledTransactions) {
      for (const tx of allTransactions) {
        const day = String(tx.Date ?? '').slice(0, 10);
        if (day < fromDate || day > toDate || day <= today) continue;
        const net = (tx.InflowConverted ?? 0) - (tx.OutflowConverted ?? 0);
        addDelta(tx.CategoryID, -net);
      }
    }

    if (includeRecurrentTransactions) {
      const templatesById = new Map(recurringTemplates.map((tpl) => [tpl.id, tpl]));
      for (const tx of projectedTransactions) {
        const day = String(tx.Date ?? '').slice(0, 10);
        if (day < fromDate || day > toDate || day <= today) continue;
        if (tx.Category === 'Split') {
          const tpl = templatesById.get(tx.RecurringTransactionID);
          if (tpl?.splits) {
            for (const line of tpl.splits) {
              addDelta(line.categoryId, (line.inflow ?? 0) - (line.outflow ?? 0));
            }
          }
        } else {
          addDelta(tx.CategoryID, (tx.InflowConverted ?? 0) - (tx.OutflowConverted ?? 0));
        }
      }
    }

    return deltas;
  }, [
    allTransactions,
    projectedTransactions,
    recurringTemplates,
    includeScheduledTransactions,
    includeRecurrentTransactions,
    fromDate,
    toDate,
    today,
  ]);
}
