import { toast } from 'sonner';
import {
  captureAppError,
  isStorageFullError,
  notifyStorageFull,
} from '@shared/lib/analytics/error-capture';
import { storageFullShortMessage } from '@shared/lib/storage-full-message';

/**
 * Extract a human-readable message from an unknown thrown value.
 *
 * Centralizes the `error instanceof Error ? error.message : fallback` idiom that
 * recurs across the app's catch blocks. Returns `error.message` for `Error`
 * instances and the `fallback` otherwise — behaviorally identical to that
 * ternary, so it does not (deliberately) coerce non-Error values to strings.
 *
 * A write the browser refused because storage is full never shows its
 * technical message: it gets the storage-full text, and the storage-full
 * notice (what to do) is shown too.
 */
export function getErrorMessage(error: unknown, fallback = 'Something went wrong'): string {
  if (isStorageFullError(error)) {
    notifyStorageFull();
    return storageFullShortMessage();
  }
  return error instanceof Error ? error.message : fallback;
}

/**
 * Show an error toast whose description is derived from a thrown value.
 *
 * Collapses the `toast.error(title, { description: getErrorMessage(error) })`
 * idiom that recurs across the app's catch blocks.
 */
export function toastError(
  title: string,
  error: unknown,
  fallback?: string,
  // A feature's own wording for errors it knows (e.g. recurringErrorMessage).
  describe: (error: unknown, fallback?: string) => string = getErrorMessage
): void {
  if (isStorageFullError(error)) {
    // The storage-full notice (shown by the capture below) says what
    // happened and what to do; a second, generic toast would only confuse.
    captureAppError(error, { source: 'toast', handled: true, component: 'toast' });
    return;
  }
  toast.error(title, { description: describe(error, fallback) });
  // A failure the user saw is always worth a report (deduplicated with the
  // query/mutation capture of the same error object).
  captureAppError(error, { source: 'toast', handled: true, component: 'toast' });
}
