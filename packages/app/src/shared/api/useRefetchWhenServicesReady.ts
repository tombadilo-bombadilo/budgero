import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useRuntimeInitialized } from '@shared/runtime/runtime-provider';
import { isServicesNotReady } from '@shared/api/query-retry';

/**
 * Queries that ran before the workspace database was open (start-up waiting
 * on the master password, a restore, a workspace switch) retry for ~15 s and
 * then give up with ServicesNotReadyError, leaving e.g. the reports list or the
 * AI settings empty until a reload. Refetch them as soon as the runtime is
 * ready.
 */
export function refetchQueriesFailedBeforeReady(queryClient: QueryClient): Promise<void> {
  return queryClient.refetchQueries({
    predicate: (query) => query.state.status === 'error' && isServicesNotReady(query.state.error),
  });
}

export function useRefetchWhenServicesReady(): void {
  const queryClient = useQueryClient();
  const initialized = useRuntimeInitialized();
  useEffect(() => {
    if (initialized) void refetchQueriesFailedBeforeReady(queryClient);
  }, [initialized, queryClient]);
}
