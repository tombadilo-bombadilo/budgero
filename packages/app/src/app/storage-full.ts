import { useEffect } from 'react';
import { toast } from 'sonner';
import { setStorageFullHandler } from '@shared/lib/analytics/error-capture';
import { storageFullDescription, storageFullTitle } from '@shared/lib/storage-full-message';

const TOAST_ID = 'storage-full';

/**
 * Asks the browser to keep Budgero's local data (it may otherwise evict it
 * under storage pressure, and persistent storage gets a larger share on some
 * browsers). Best effort: the browser can say no.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!storage?.persist) return false;
    if (storage.persisted && (await storage.persisted())) return true;
    return await storage.persist();
  } catch {
    return false;
  }
}

/**
 * When the browser runs out of storage for Budgero, local saves fail. Tell
 * the user what happened and what to do, once, and keep the message up until
 * they close it. The text is read when the notice shows, so it follows the
 * current language.
 */
export function useStorageFullNotice(): void {
  useEffect(() => {
    void requestPersistentStorage();
    setStorageFullHandler(() => {
      toast.error(storageFullTitle(), {
        id: TOAST_ID,
        duration: Infinity,
        description: storageFullDescription(),
      });
    });
    return () => setStorageFullHandler(null);
  }, []);
}
