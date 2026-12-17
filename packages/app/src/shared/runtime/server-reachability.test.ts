import { afterEach, describe, expect, it, vi } from 'vitest';

import { isServerKnownUnreachable } from './server-reachability';

const state = { lastChecked: 0, apiReachable: false };
vi.mock('@shared/runtime/connectivity-service', () => ({
  getConnectivityService: () => ({ getState: () => state }),
}));

describe('isServerKnownUnreachable', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    state.lastChecked = 0;
    state.apiReachable = false;
  });

  it('is false before the first probe', () => {
    expect(isServerKnownUnreachable()).toBe(false);
  });

  it('is true when the device says it is offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(isServerKnownUnreachable()).toBe(true);
  });

  it('is true after a recent probe that got no answer, although the device says online', () => {
    state.lastChecked = Date.now() - 5_000;
    expect(isServerKnownUnreachable()).toBe(true);
  });

  it('is false after a probe that reached the server', () => {
    state.lastChecked = Date.now() - 5_000;
    state.apiReachable = true;
    expect(isServerKnownUnreachable()).toBe(false);
  });

  it('ignores an old probe', () => {
    state.lastChecked = Date.now() - 120_000;
    expect(isServerKnownUnreachable()).toBe(false);
  });
});
