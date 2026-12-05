import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { BUDGET_SPACES_QUERY_KEY, PROFILE_QUERY_KEY } from '@shared/runtime/account-queries';
import { readLoadedAccountData } from './account-data';

const spaces = [{ space_id: 's1', invitation_status: 'accepted' }];
const profile = { id: 'user-1', primary_space_id: 's1' };

describe('readLoadedAccountData', () => {
  it('hands over the profile hint and the space list when both are fresh', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(PROFILE_QUERY_KEY, profile);
    queryClient.setQueryData(BUDGET_SPACES_QUERY_KEY, spaces);

    expect(readLoadedAccountData(queryClient)).toEqual({
      profile: { primary_space_id: 's1' },
      spaces,
    });
  });

  it('hands over nothing when either is missing', () => {
    const queryClient = new QueryClient();
    expect(readLoadedAccountData(queryClient)).toBeUndefined();

    queryClient.setQueryData(PROFILE_QUERY_KEY, profile);
    expect(readLoadedAccountData(queryClient)).toBeUndefined();
  });

  it('hands over nothing once a query was invalidated', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(PROFILE_QUERY_KEY, profile);
    queryClient.setQueryData(BUDGET_SPACES_QUERY_KEY, spaces);

    await queryClient.invalidateQueries({ queryKey: BUDGET_SPACES_QUERY_KEY });

    expect(readLoadedAccountData(queryClient)).toBeUndefined();
  });

  it('hands over nothing when the space list is older than its stale time', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(PROFILE_QUERY_KEY, profile);
    queryClient.setQueryData(BUDGET_SPACES_QUERY_KEY, spaces, { updatedAt: Date.now() - 31_000 });

    expect(readLoadedAccountData(queryClient)).toBeUndefined();
  });

  it('accepts a profile loaded before a long password prompt', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(PROFILE_QUERY_KEY, profile, { updatedAt: Date.now() - 120_000 });
    queryClient.setQueryData(BUDGET_SPACES_QUERY_KEY, spaces);

    expect(readLoadedAccountData(queryClient)).toBeDefined();
  });
});
