import { parseISO } from 'date-fns';
import { formatDate } from '@shared/lib/date-format';

/** A stored transaction date as shown in the transfer dialogs. */
export function formatShortDate(iso: string): string {
  try {
    return formatDate(parseISO(iso.slice(0, 10)), 'MMM d, yyyy');
  } catch {
    return iso.slice(0, 10);
  }
}
