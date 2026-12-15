import { useEffect, useState } from 'react';
import { getTodayISO } from '@shared/lib/date-utils';
import { chosenTimeZone, subscribeDatePreferences } from '@shared/lib/date-preferences';

/** With a chosen time zone its midnight isn't the device's: check this often. */
const ZONE_CHECK_MS = 15 * 60_000;

/** Milliseconds until just after the next local midnight. */
function untilNextDay(now = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  const wait = Math.max(1_000, next.getTime() - now.getTime());
  return chosenTimeZone() ? Math.min(wait, ZONE_CHECK_MS) : wait;
}

/**
 * The user's day (YYYY-MM-DD, in their time zone setting) that turns over at
 * midnight, and is re-read when the tab comes back (timers sleep in
 * background tabs) or the time zone setting changes.
 */
export function useLocalToday(): string {
  const [today, setToday] = useState(getTodayISO);
  useEffect(() => {
    const check = () => setToday(getTodayISO());
    let timer = window.setTimeout(function tick() {
      check();
      timer = window.setTimeout(tick, untilNextDay());
    }, untilNextDay());
    const unsubscribe = subscribeDatePreferences(check);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, []);
  return today;
}
