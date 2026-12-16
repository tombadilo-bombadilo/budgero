import { setTodayTimeZone } from '@budgero/core/browser';
import { chosenTimeZone, subscribeDatePreferences } from '@shared/lib/date-preferences';

let installed = false;

/**
 * Core services read "today" (recurring due dates, balances as of today, …)
 * in the user's time zone setting, the same as the app does.
 */
export function installTodayTimeZone(): void {
  if (installed) return;
  installed = true;
  const apply = () => setTodayTimeZone(chosenTimeZone());
  apply();
  subscribeDatePreferences(apply);
}
