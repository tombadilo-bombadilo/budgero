import { describe, expect, it } from 'vitest';

import { bypassesStartupGuards, isRecoveryRoute } from './policy';

describe('isRecoveryRoute', () => {
  it('includes /join so invited users can redeem a share code without an active plan', () => {
    expect(isRecoveryRoute('/join')).toBe(true);
  });

  it('matches exact recovery routes only exactly', () => {
    expect(isRecoveryRoute('/subscription/success')).toBe(true);
    expect(isRecoveryRoute('/subscription/success/extra')).toBe(false);
    expect(isRecoveryRoute('/join/extra')).toBe(false);
  });

  it('matches settings recovery routes by prefix', () => {
    expect(isRecoveryRoute('/settings/subscription')).toBe(true);
    expect(isRecoveryRoute('/settings/workspaces')).toBe(true);
    expect(isRecoveryRoute('/settings/account')).toBe(true);
    expect(isRecoveryRoute('/settings/data')).toBe(true);
    expect(isRecoveryRoute('/dashboard')).toBe(false);
  });
});

describe('bypassesStartupGuards', () => {
  const active = { canAccessApp: true, nothingToOpen: false };

  it('opens settings pages normally for someone with access and a workspace', () => {
    expect(bypassesStartupGuards('/settings/data', active)).toBe(false);
    expect(bypassesStartupGuards('/settings/account', active)).toBe(false);
  });

  it('lets settings pages through without an active plan or with nothing to open', () => {
    expect(
      bypassesStartupGuards('/settings/data', { canAccessApp: false, nothingToOpen: false })
    ).toBe(true);
    expect(
      bypassesStartupGuards('/settings/subscription', {
        canAccessApp: true,
        nothingToOpen: true,
      })
    ).toBe(true);
  });

  it('always lets the exact recovery routes through', () => {
    expect(bypassesStartupGuards('/join', active)).toBe(true);
    expect(bypassesStartupGuards('/subscription/success', active)).toBe(true);
  });

  it('never bypasses other routes', () => {
    expect(bypassesStartupGuards('/dashboard', { canAccessApp: false, nothingToOpen: true })).toBe(
      false
    );
  });
});
