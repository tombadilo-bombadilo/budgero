import type { QueryClient } from '@tanstack/react-query';
import type { LoadedAccountData } from '@budgero/runtime';
import { getBudgetSpacesQueryOptions } from '@features/budget-sharing/lib/workspaces/queries';
import type { User } from '@shared/model/auth';
import type { BudgetSpaceSummary } from '@shared/model/budget-spaces';
import { BUDGET_SPACES_QUERY_KEY, PROFILE_QUERY_KEY } from '@shared/runtime/account-queries';

// How old each may be, matching the stale times of their queries.
const PROFILE_MAX_AGE_MS = 5 * 60_000;
const SPACES_MAX_AGE_MS = getBudgetSpacesQueryOptions().staleTime;

/**
 * The profile and space list the startup gates just loaded, for
 * `runtime.init({ accountData })`: init then runs on them instead of fetching
 * both again. Undefined unless both are in the cache, recent and not
 * invalidated (offline start, a retry minutes later): init then asks the
 * server itself, as before.
 */
export function readLoadedAccountData(queryClient: QueryClient): LoadedAccountData | undefined {
  const cache = queryClient.getQueryCache();
  const profile = cache.find<User | undefined>({ queryKey: PROFILE_QUERY_KEY, exact: true });
  const spaces = cache.find<BudgetSpaceSummary[]>({
    queryKey: BUDGET_SPACES_QUERY_KEY,
    exact: true,
  });
  if (!profile?.state.data || !Array.isArray(spaces?.state.data)) return undefined;
  if (profile.isStaleByTime(PROFILE_MAX_AGE_MS) || spaces.isStaleByTime(SPACES_MAX_AGE_MS)) {
    return undefined;
  }
  return {
    profile: { primary_space_id: profile.state.data.primary_space_id },
    spaces: spaces.state.data,
  };
}
