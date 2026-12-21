import { useCallback, useMemo, useState } from 'react';
import { useProfile } from '@entities/user/api/useAuth';
import { userScope, useSyncedState } from '@shared/lib/synced-state';
import { IMPORT_OPTIONS_KEY, parseImportOptions, type ImportOptions } from '../lib/import-options';

/**
 * This user's import dialog switches, synced across devices like the other
 * personal settings. Each change merges just its own field. Where nothing can
 * be written (the demo, before the database is read) a change lasts for the visit.
 */
export function useImportOptions() {
  const profile = useProfile();
  const userId = profile.data?.id ?? null;
  const synced = useSyncedState<Partial<ImportOptions>>(
    userId ? userScope(userId) : null,
    IMPORT_OPTIONS_KEY,
    { cache: true }
  );
  const { merge, canWrite, value } = synced;
  const [visitOnly, setVisitOnly] = useState<Partial<ImportOptions>>({});
  const options = useMemo(
    () => ({ ...parseImportOptions(value), ...visitOnly }),
    [value, visitOnly]
  );

  const update = useCallback(
    (patch: Partial<ImportOptions>) => {
      if (!canWrite) {
        setVisitOnly((previous) => ({ ...previous, ...patch }));
        return;
      }
      setVisitOnly((previous) => {
        const written = new Set(Object.keys(patch));
        return Object.fromEntries(Object.entries(previous).filter(([key]) => !written.has(key)));
      });
      void merge({ set: patch }).catch(() => {
        /* nothing changed; the next change writes again */
      });
    },
    [canWrite, merge]
  );

  return { options, update };
}
