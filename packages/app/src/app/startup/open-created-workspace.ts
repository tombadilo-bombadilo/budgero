import type { QueryClient } from '@tanstack/react-query';
import type { AppRuntime } from '@shared/runtime/app-runtime';
import { switchWorkspaceAndSyncBudgetState } from '@shared/runtime/budget-gate';

/**
 * Opens the workspace that was just created on the "create your workspace"
 * screen. On a fresh load nothing is needed: the startup gates start the
 * runtime on it once the workspace list refreshes. A runtime that is already
 * running with nothing open (the last workspace was deleted in this session)
 * is not started again, so the new workspace is opened here; otherwise the
 * app waits on "Loading budgets…" until a reload.
 */
export async function openCreatedWorkspace({
  runtime,
  queryClient,
  spaceId,
}: {
  runtime: Pick<
    AppRuntime,
    'isInitialized' | 'refreshSpaces' | 'switchSpace' | 'services' | 'getActiveSpaceId'
  >;
  queryClient: Pick<QueryClient, 'setQueryData'>;
  spaceId: string;
}): Promise<void> {
  if (!runtime.isInitialized()) return;
  await runtime.refreshSpaces();
  await switchWorkspaceAndSyncBudgetState({ runtime, queryClient, spaceId });
}
