/**
 * Queries that hold account data (the profile, the list of budget spaces)
 * rather than rows of the active space's database. They stay valid when a
 * space is opened, so startup does not drop and fetch them again.
 */
export const PROFILE_QUERY_KEY = ['profile'] as const;
export const BUDGET_SPACES_QUERY_KEY = ['budget-spaces'] as const;

export function isAccountQuery(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === PROFILE_QUERY_KEY[0] || queryKey[0] === BUDGET_SPACES_QUERY_KEY[0];
}
