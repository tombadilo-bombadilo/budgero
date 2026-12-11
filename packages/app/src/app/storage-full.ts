import { useEffect } from 'react';
import { useLingui } from '@lingui/react/macro';
import { toast } from 'sonner';
import { setStorageFullHandler } from '@shared/lib/analytics/error-capture';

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
 * they close it.
 */
export function useStorageFullNotice(): void {
  const { t } = useLingui();
  useEffect(() => {
    void requestPersistentStorage();
    setStorageFullHandler(() => {
      toast.error(t`Your browser is out of storage space for Budgero`, {
        id: TOAST_ID,
        duration: Infinity,
        description: t`Recent changes could not be saved on this device. Free up disk space, or remove other websites' data in your browser settings, then reload Budgero.`,
      });
    });
    return () => setStorageFullHandler(null);
  }, [t]);
}
