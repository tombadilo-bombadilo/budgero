import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getGlobalToken, getLastTokenMiss, isSignedIn } from '@shared/lib/clerk-token-manager';
import { ClerkTokenSetup } from './ClerkTokenSetup';

const clerk = vi.hoisted(() => ({
  getToken: vi.fn(),
  isSignedIn: true,
}));
const health = vi.hoisted(() => ({ checkApiHealth: vi.fn(async () => false) }));

vi.mock('@clerk/clerk-react', () => ({
  useAuth: () => ({ getToken: clerk.getToken, isSignedIn: clerk.isSignedIn }),
  useClerk: () => ({ loaded: true, status: 'ready' }),
  useUser: () => ({ user: null }),
}));
vi.mock('@shared/api/health', () => health);
vi.mock('@shared/runtime/connectivity-service', () => ({
  getConnectivityService: () => ({ addListener: () => () => {}, refresh: vi.fn() }),
}));
vi.mock('@shared/runtime/global', () => ({ getRuntime: () => null }));

describe('ClerkTokenSetup token getter', () => {
  beforeEach(() => {
    clerk.getToken.mockReset();
    clerk.isSignedIn = true;
    render(
      <ClerkTokenSetup>
        <div />
      </ClerkTokenSetup>
    );
  });

  afterEach(() => vi.useRealTimers());

  it('hands out the token without asking the API health endpoint first', async () => {
    clerk.getToken.mockResolvedValue('tok');
    await expect(getGlobalToken()).resolves.toBe('tok');
    expect(health.checkApiHealth).not.toHaveBeenCalled();
    expect(isSignedIn()).toBe(true);
  });

  it('gives up on a token that never comes and says why', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clerk.getToken.mockReturnValue(new Promise(() => {}));
    const pending = getGlobalToken();
    await vi.advanceTimersByTimeAsync(8000);
    await expect(pending).resolves.toBeNull();
    expect(getLastTokenMiss()).toBe('clerk_timeout');
  });

  it('records an empty token from Clerk', async () => {
    clerk.getToken.mockResolvedValue(null);
    await expect(getGlobalToken()).resolves.toBeNull();
    expect(getLastTokenMiss()).toBe('clerk_null');
  });
});
