import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, apiClient, apiRouteOf } from './api-client';

const tokens = vi.hoisted(() => ({
  queue: [] as (string | null)[],
  signedIn: true,
  miss: null as string | null,
}));

vi.mock('@shared/lib/clerk-token-manager', () => ({
  getGlobalToken: vi.fn(async () => {
    const next = tokens.queue.length ? tokens.queue.shift()! : null;
    tokens.miss = next ? null : 'clerk_null';
    return next;
  }),
  getLastTokenMiss: () => tokens.miss,
  isSignedIn: () => tokens.signedIn,
}));

function authHeader(call: unknown[]): string | null {
  const init = call[1] as RequestInit;
  return new Headers(init.headers).get('Authorization');
}

describe('api-client auth token', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    tokens.queue = [];
    tokens.signedIn = true;
    fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks once more when a signed-in user gets no token, and sends the token it gets', async () => {
    tokens.queue = [null, 'tok-2'];
    const pending = apiClient.post('/profile/onboarding', { status: 'completed' });
    await vi.advanceTimersByTimeAsync(600);
    await pending;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(authHeader(fetchMock.mock.calls[0]!)).toBe('Bearer tok-2');
  });

  it('does not wait when nobody is signed in', async () => {
    tokens.signedIn = false;
    await apiClient.get('/version');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(authHeader(fetchMock.mock.calls[0]!)).toBeNull();
  });

  it('tags a failed call with its route, the missing token and why', async () => {
    tokens.queue = [null, null];
    fetchMock.mockResolvedValue(
      new Response('{"message":"missing authorization header"}', { status: 401 })
    );
    const pending = apiClient
      .get('/push/queue?space_id=dc9acb1a-a48b-4948-80a7-43e2c5a082fd')
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(600);
    const error = (await pending) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(401);
    expect(error.route).toBe('/push/queue');
    expect(error.sentToken).toBe(false);
    expect(error.tokenMiss).toBe('clerk_null');
  });
});

describe('apiRouteOf', () => {
  it('keeps our route segments and replaces IDs', () => {
    expect(apiRouteOf('/budget-spaces/95830daf-f59d-40a5-b03c-ec3dee2d3906/members')).toBe(
      '/budget-spaces/:id/members'
    );
    expect(apiRouteOf('/database/blob/history/42/restore?mode=replay')).toBe(
      '/database/blob/history/:id/restore'
    );
    expect(apiRouteOf('/admin/users/user_3MxBh05b6SUyU0EEKJGzSKj02i9')).toBe('/admin/users/:id');
    expect(apiRouteOf('/profile/onboarding')).toBe('/profile/onboarding');
  });
});
