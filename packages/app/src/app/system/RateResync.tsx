import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getRuntime } from '@shared/runtime/global';
import { useUiStore } from '@shared/store/useUiStore';
import { getTodayISO } from '@shared/lib/date-utils';

const OFFICIAL_RATE_REFRESH_PREFIX = 'budgero:official-rate-refresh:';

/** Wait this long after the last ledger change before the accounts are trued up. */
const TRUE_UP_SETTLE_MS = 150;

/** This device is behind the server: look again after this long, then twice as long. */
const BEHIND_RETRY_MS = 3_000;
const BEHIND_RETRY_MAX_MS = 5 * 60_000;

/** Everything that shows a converted amount or a balance. */
const REVALUED_QUERY_KEYS = [
  ['transactions'],
  ['allTransactions'],
  ['allTransactionsDetailed'],
  ['allTransactionsAnalytics'],
  ['accounts'],
  ['monthlyBudget'],
  ['readyToAssign'],
  ['revaluationSummary'],
  ['balanceByDates'],
  ['onBudgetBalance'],
  ['onBudgetBalanceByDates'],
  ['recurringOccurrences'],
] as const;

/**
 * Re-resolves offline/manual-rate conversions to official rates when the app
 * (re)gains connectivity. Runs once on mount and on every browser online
 * event; the official daily-rate refresh is limited to once per calendar day
 * per budget and browser. The manual-rate resync is gated by the user_meta
 * ResyncRatesOnReconnect opt-in (default on).
 * Rows the user pinned (ExchangeRateOverride) are never touched.
 *
 * After that first run it also trues up foreign-currency accounts right after
 * every change to the ledger, so what an exchange cost (or a deleted transfer
 * gave back) shows at once in the account and in Ready to Assign, not at the
 * next app start. Every saved, undone or synced change invalidates the
 * `accounts` queries and they load again; both are the signal (an invalidation
 * of a query that is still invalid is silent, its reload is not). This
 * true-up is local and derived from the ledger (balance in the account's
 * currency × today's rate), so it uploads nothing: the daily run publishes
 * the journal, and a device that receives the same change runs its own.
 */
export function RateResync() {
  const queryClient = useQueryClient();
  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const budgetId = selectedBudget?.ID;
  const spaceId = selectedBudget?.SpaceID;
  const lastOfficialRefreshKey = useRef<string | null>(null);

  useEffect(() => {
    if (!budgetId || !spaceId) return undefined;
    let running = false;
    let cancelled = false;
    // The daily run goes before any true-up: it also saves and uploads. It
    // cannot start while the budget is locked or offline, so a ledger change
    // tries it again until it has run once.
    let dailyRunDone = false;
    let trueUpTimer: ReturnType<typeof setTimeout> | undefined;
    let trueUpWaiting = false;
    let behindTimer: ReturnType<typeof setTimeout> | undefined;
    let behindRetryMs = BEHIND_RETRY_MS;

    // The missing changes are on their way (or the server can't be reached).
    const retryWhenCaughtUp = () => {
      if (cancelled) return;
      if (behindTimer) clearTimeout(behindTimer);
      behindTimer = setTimeout(() => void resync(), behindRetryMs);
      behindRetryMs = Math.min(behindRetryMs * 2, BEHIND_RETRY_MAX_MS);
    };

    const scheduleTrueUp = () => {
      if (cancelled) return;
      if (trueUpTimer) clearTimeout(trueUpTimer);
      trueUpTimer = setTimeout(() => void trueUp(), TRUE_UP_SETTLE_MS);
    };
    const afterRun = () => {
      running = false;
      if (trueUpWaiting) {
        trueUpWaiting = false;
        scheduleTrueUp();
      }
    };

    const trueUp = async () => {
      if (cancelled) return;
      if (running) {
        trueUpWaiting = true;
        return;
      }
      if (!dailyRunDone) {
        void resync();
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const runtime = getRuntime();
      if (!runtime || runtime.getActiveSpaceId() !== spaceId || !runtime.servicesReady()) return;
      running = true;
      try {
        const revalued = await runtime.services().currency.revalueAccounts(budgetId);
        if (revalued > 0 && !cancelled) {
          await Promise.all(
            REVALUED_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey }))
          );
        }
      } catch {
        // Best-effort: the next change or the daily run tries again.
      } finally {
        afterRun();
      }
    };

    const resync = async () => {
      if (running || cancelled) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const runtime = getRuntime();
      if (!runtime || runtime.getActiveSpaceId() !== spaceId || !runtime.servicesReady()) return;
      const services = runtime.services();
      const isCurrent = () =>
        !cancelled && runtime.getActiveSpaceId() === spaceId && runtime.services() === services;
      running = true;
      try {
        // Never publish from an old copy: a tab that slept is behind the
        // server until it has caught up.
        if (!(await runtime.prepareDerivedUpload())) {
          retryWhenCaughtUp();
          return;
        }
        if (!isCurrent()) return;
        let changed = 0;
        let refreshedOfficialRates = false;
        const refreshKey = `${spaceId}:${budgetId}:${getTodayISO()}`;
        const refreshStorageKey = `${OFFICIAL_RATE_REFRESH_PREFIX}${spaceId}:${budgetId}`;
        let refreshedToday = lastOfficialRefreshKey.current === refreshKey;
        if (!refreshedToday) {
          try {
            refreshedToday = window.localStorage.getItem(refreshStorageKey) === refreshKey;
          } catch {
            // Private browsing or storage restrictions should not block resync.
          }
        }
        if (!refreshedToday) {
          try {
            await services.currency.refreshOfficialRates(budgetId);
            refreshedOfficialRates = true;
          } catch {
            // A provider outage must not block reconciliation with cached or
            // custom rates. Leave the refresh unmarked so reconnect can retry.
          }
        }
        if (!isCurrent()) return;
        if (services.userMeta.getResyncRatesOnReconnect()) {
          changed += await services.currency.resyncPendingConversions(budgetId);
        }
        if (!isCurrent()) return;
        // Daily true-up: converted balances follow native × latest rate,
        // journaled per account in account_revaluations.
        changed += await services.currency.revalueAccounts(budgetId);
        if (!isCurrent()) return;
        if (refreshedOfficialRates || changed > 0) {
          // These service calls bypass the mutation executor and therefore
          // have no mutation-log entry or automatic local/snapshot persist.
          const published = await runtime.publishDerivedData();
          if (!isCurrent()) return;
          if (published) behindRetryMs = BEHIND_RETRY_MS;
          else retryWhenCaughtUp();
          if (published && refreshedOfficialRates) {
            lastOfficialRefreshKey.current = refreshKey;
            try {
              window.localStorage.setItem(refreshStorageKey, refreshKey);
            } catch {
              // The in-memory marker still avoids repeat work this session.
            }
          }
          await Promise.all(
            REVALUED_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey }))
          );
        }
      } catch {
        // Best-effort: a failed resync retries on the next online event.
      } finally {
        dailyRunDone = true;
        afterRun();
      }
    };

    void resync();
    window.addEventListener('online', resync);
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.query.queryKey[0] !== 'accounts') return;
      if (event.action.type !== 'invalidate' && event.action.type !== 'success') return;
      scheduleTrueUp();
    });
    return () => {
      cancelled = true;
      if (trueUpTimer) clearTimeout(trueUpTimer);
      if (behindTimer) clearTimeout(behindTimer);
      unsubscribe();
      window.removeEventListener('online', resync);
    };
  }, [budgetId, spaceId, queryClient]);

  return null;
}
