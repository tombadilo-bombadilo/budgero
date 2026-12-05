import { spaceApi } from '@shared/api/api-client';
import { BUDGET_SPACES_QUERY_KEY } from '@shared/runtime/account-queries';

export { BUDGET_SPACES_QUERY_KEY };

export function getBudgetSpacesQueryOptions() {
  return {
    queryKey: BUDGET_SPACES_QUERY_KEY,
    queryFn: () => spaceApi.listSpaces(),
    staleTime: 30_000,
  };
}
