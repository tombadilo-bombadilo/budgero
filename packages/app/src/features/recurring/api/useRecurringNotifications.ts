import { currencyDisplayFor } from '@shared/lib/number-format';
import { useLingui } from '@lingui/react/macro';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRuntime } from '@shared/runtime/runtime-provider';
import { useUiStore } from '@shared/store/useUiStore';
import { useMarkRecurringOccurrenceNotified } from '@entities/recurring/api/useRecurringTransactions';
import {
  getNotificationPermission,
  readNotificationPermission,
  requestNotificationPermission,
  sendNotification,
} from '@shared/lib/notifications';
import { formatDateISO, getTodayISO } from '@shared/lib/date-utils';
import { isNativeApp } from '@shared/lib/native/capacitor';
import {
  forgetNativeReminder,
  nativeReminderState,
  syncNativeReminders,
  type PlannedReminder,
} from '@shared/lib/native/reminders';
import { formatMilli } from '@shared/lib/currency/milli';
import type { RecurringOccurrenceWithTemplate } from '@budgero/core/browser';

const CHECK_INTERVAL_MS = 1000 * 60 * 15; // 15 minutes
/** Android app: how far ahead reminders are handed to the phone. */
const NATIVE_LOOKAHEAD_DAYS = 45;

function shiftDate(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.slice(0, 10).split('-').map(Number);
  return formatDateISO(new Date(year, month - 1, day + days));
}

interface RecurringNotificationOptions {
  autoCheck?: boolean;
}

export function useRecurringNotifications(options: RecurringNotificationOptions = {}) {
  const { t } = useLingui();

  const autoCheck = options.autoCheck ?? true;
  const runtime = useRuntime();
  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const budgetId = selectedBudget?.ID ?? 0;
  const markNotified = useMarkRecurringOccurrenceNotified();
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermission()
  );
  const lastRunRef = useRef<number>(0);

  // The Android app only knows its permission asynchronously.
  useEffect(() => {
    if (!isNativeApp()) return;
    let cancelled = false;
    void readNotificationPermission().then((result) => {
      if (!cancelled) setPermission(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const ensurePermission = useCallback(async () => {
    const result = await requestNotificationPermission();
    setPermission(result);
    return result;
  }, []);

  useEffect(() => {
    if (!budgetId) return;
    if (permission !== 'granted') return;
    if (!autoCheck) return;

    let cancelled = false;
    const currency = selectedBudget?.DisplayCurrency || 'USD';
    const currencyFormatter = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      currencyDisplay: currencyDisplayFor(currency),
    });

    const native = isNativeApp();

    const textForOccurrence = (occurrence: RecurringOccurrenceWithTemplate) => {
      const { template } = occurrence;
      const title =
        template.direction === 'inflow'
          ? t`Incoming: ${template.name}`
          : t`Upcoming bill: ${template.name}`;
      const amount = formatMilli(currencyFormatter, template.amount);
      const prefix = template.direction === 'outflow' ? '-' : '';
      const body = `${occurrence.dueDate} • ${prefix}${amount}`;
      return { title, body };
    };

    const notifyForOccurrence = async (occurrence: RecurringOccurrenceWithTemplate) => {
      // Android app: the phone shows reminders that were handed to it.
      const handedOver = native ? nativeReminderState(occurrence.id) : 'none';
      if (handedOver === 'pending') return;

      const delivered =
        handedOver === 'shown' ||
        (await sendNotification(textForOccurrence(occurrence).title, {
          body: textForOccurrence(occurrence).body,
          tag: `recurring-${occurrence.id}`,
          silent: false,
          id: occurrence.id,
        }));

      if (delivered) {
        try {
          await markNotified.mutateAsync({ id: occurrence.id });
          forgetNativeReminder(occurrence.id);
        } catch (error) {
          console.warn('[RecurringNotifications] Failed to mark occurrence notified', error);
        }
      }
    };

    // Android app: hand the coming reminders to the phone, so they also show
    // when Budgero is closed.
    const scheduleAhead = async (today: string) => {
      const upcoming = runtime.services().recurring.listOccurrences(budgetId, {
        status: 'scheduled',
        fromDate: today,
        toDate: shiftDate(today, NATIVE_LOOKAHEAD_DAYS),
      });
      const wanted: PlannedReminder[] = [];
      for (const occurrence of upcoming) {
        if (!occurrence.template.active || occurrence.notifiedAt) continue;
        wanted.push({
          id: occurrence.id,
          budgetId,
          notifyDate: shiftDate(occurrence.dueDate, -(occurrence.template.notifyDaysBefore || 0)),
          ...textForOccurrence(occurrence),
        });
      }
      await syncNativeReminders(wanted, budgetId);
    };

    const checkOccurrences = async () => {
      try {
        const now = Date.now();
        if (now - lastRunRef.current < 1000 * 60) {
          return;
        }
        lastRunRef.current = now;

        const today = getTodayISO();
        if (native) {
          try {
            await scheduleAhead(today);
          } catch (error) {
            console.warn('[RecurringNotifications] Failed to schedule reminders', error);
          }
          if (cancelled) return;
        }
        const services = runtime.services();
        const candidates = services.recurring.listNotificationCandidates(today, budgetId);
        if (!Array.isArray(candidates) || !candidates.length || cancelled) return;

        for (const occurrence of candidates) {
          if (cancelled) break;
          await notifyForOccurrence(occurrence);
        }
      } catch (error) {
        console.warn('[RecurringNotifications] Failed to check notifications', error);
      }
    };

    void checkOccurrences();
    const interval = window.setInterval(checkOccurrences, CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [autoCheck, budgetId, markNotified, permission, runtime, selectedBudget?.DisplayCurrency, t]);

  return {
    permission,
    requestPermission: ensurePermission,
  };
}
