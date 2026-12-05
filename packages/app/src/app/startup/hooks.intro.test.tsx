import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SPACE_CACHE_STORAGE } from '@budgero/runtime';
import type { User } from '@shared/model/auth';
import { useAuthStartupSnapshot, useIntroStartupSnapshot } from './hooks';

const env = vi.hoisted(() => ({
  listSpaces: vi.fn(async () => [] as unknown[]),
  hasLocalPassword: false,
  profileQuery: {
    data: undefined as unknown,
    error: null as unknown,
    isLoading: false,
    isError: false,
  },
}));

vi.mock('@shared/lib/env', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/lib/env')>()),
  IS_SELF_HOSTABLE_BUILD: true,
}));
vi.mock('@shared/lib/crypto', () => ({
  MasterPasswordManager: { hasPassword: () => env.hasLocalPassword },
}));
vi.mock('@entities/user/api/useAuth', () => ({
  useProfile: () => env.profileQuery,
  useOptionalClerkAuth: () => null,
}));
vi.mock('@features/budget-sharing/lib/workspaces/queries', () => ({
  getBudgetSpacesQueryOptions: () => ({
    queryKey: ['budget-spaces'],
    queryFn: env.listSpaces,
    staleTime: 30_000,
  }),
}));
vi.mock('@shared/model/useSelfHostAuth', () => ({
  useSelfHostAuth: (select: (s: unknown) => unknown) =>
    select({ token: 'token', clearSession: vi.fn() }),
}));
vi.mock('@shared/runtime/connectivity-service', () => ({
  getConnectivityService: () => ({
    getState: () => ({ lastChecked: 1, apiReachable: true, overall: true }),
    addListener: () => () => undefined,
  }),
}));

const user = (patch: Partial<User>) => ({ id: 'user-1', email: 'u@example.com', ...patch }) as User;

beforeEach(() => {
  localStorage.clear();
  env.hasLocalPassword = false;
  env.listSpaces.mockClear();
  document.head.querySelectorAll('link[rel="preload"]').forEach((link) => link.remove());
  env.profileQuery = { data: undefined, error: null, isLoading: false, isError: false };
});

describe('onboarding (intro) gate', () => {
  it('opens for a new account the server says is not set up', () => {
    const { result } = renderHook(() =>
      useIntroStartupSnapshot(
        true,
        user({ is_master_password_set: false, onboarding_status: 'pending' })
      )
    );
    expect(result.current.status).toBe('intro_required');
  });

  it('never opens for an account with a master password, on a new device', () => {
    const { result } = renderHook(() =>
      useIntroStartupSnapshot(true, user({ is_master_password_set: true }))
    );
    expect(result.current.status).toBe('ready');
  });

  it('never opens for an account that completed onboarding', () => {
    const { result } = renderHook(() =>
      useIntroStartupSnapshot(
        true,
        user({ is_master_password_set: false, onboarding_status: 'completed' })
      )
    );
    expect(result.current.status).toBe('ready');
  });

  it('does not open without a profile (offline, or not loaded yet)', () => {
    const { result } = renderHook(() => useIntroStartupSnapshot(true, undefined));
    expect(result.current.status).toBe('ready');
  });
});

describe('auth snapshot (self-host)', () => {
  let queryClient: QueryClient;
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );

  beforeEach(() => {
    queryClient = new QueryClient();
  });

  it('loads the space list alongside the profile on a device that has opened a workspace', async () => {
    localStorage.setItem(
      SPACE_CACHE_STORAGE,
      JSON.stringify([{ space_id: 's1', invitation_status: 'accepted' }])
    );
    env.listSpaces.mockResolvedValue([{ space_id: 's1', invitation_status: 'accepted' }]);
    env.profileQuery = { data: undefined, error: null, isLoading: true, isError: false };

    renderHook(() => useAuthStartupSnapshot(), { wrapper });

    await waitFor(() => {
      expect(queryClient.getQueryData(['budget-spaces'])).toEqual([
        { space_id: 's1', invitation_status: 'accepted' },
      ]);
    });
    expect(env.listSpaces).toHaveBeenCalledTimes(1);
  });

  it('leaves the space list to the workspace gate on a device with no cached workspace', () => {
    env.profileQuery = { data: undefined, error: null, isLoading: true, isError: false };

    renderHook(() => useAuthStartupSnapshot(), { wrapper });

    expect(env.listSpaces).not.toHaveBeenCalled();
  });

  it('starts the database engine download while the profile loads', () => {
    env.profileQuery = { data: undefined, error: null, isLoading: true, isError: false };

    renderHook(() => useAuthStartupSnapshot(), { wrapper });

    const hrefs = Array.from(document.head.querySelectorAll('link[rel="preload"]')).map((link) =>
      link.getAttribute('href')
    );
    expect(hrefs).toEqual(['/sql.js/sql-wasm.js', '/sql.js/sql-wasm.wasm']);
  });

  it('starts nothing before the profile request does', () => {
    renderHook(() => useAuthStartupSnapshot(), { wrapper });

    expect(env.listSpaces).not.toHaveBeenCalled();
    expect(document.head.querySelector('link[rel="preload"]')).toBeNull();
  });

  it('stays loading while the profile query has not started (reload before unlock)', () => {
    // useProfile waits for the first connectivity probe: idle, no data, no error.
    const { result } = renderHook(() => useAuthStartupSnapshot(), { wrapper });
    expect(result.current.status).toBe('loading');
  });

  it('is ready once the profile is there', () => {
    env.profileQuery = {
      data: user({ is_master_password_set: true, subscription_status: 'active' }),
      error: null,
      isLoading: false,
      isError: false,
    };
    const { result } = renderHook(() => useAuthStartupSnapshot(), { wrapper });
    expect(result.current.status).not.toBe('loading');
    expect(result.current.user?.id).toBe('user-1');
  });
});
