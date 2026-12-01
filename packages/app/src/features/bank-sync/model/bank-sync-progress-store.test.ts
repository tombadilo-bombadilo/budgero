import { beforeEach, describe, expect, it } from 'vitest';
import { useBankSyncProgressStore } from './bank-sync-progress-store';

describe('useBankSyncProgressStore', () => {
  beforeEach(() => {
    useBankSyncProgressStore.getState().dismiss();
  });

  it('tracks running progress events', () => {
    useBankSyncProgressStore.getState().applyEvent({
      phase: 'importing',
      current: 1,
      total: 3,
      accountName: 'Cont Tinel',
      trigger: 'manual',
    });
    const state = useBankSyncProgressStore.getState();
    expect(state.status).toBe('running');
    expect(state.phase).toBe('importing');
    expect(state.current).toBe(1);
    expect(state.total).toBe(3);
    expect(state.accountName).toBe('Cont Tinel');
  });

  it('marks success when finish has no errors', () => {
    useBankSyncProgressStore.getState().finish({ imported: 2, reviews: 0, errors: [] }, 'auto');
    const state = useBankSyncProgressStore.getState();
    expect(state.status).toBe('success');
    expect(state.imported).toBe(2);
    expect(state.trigger).toBe('auto');
  });

  it('marks partial when imports and errors both present', () => {
    useBankSyncProgressStore
      .getState()
      .finish({ imported: 1, reviews: 0, errors: ['oops'] }, 'manual');
    expect(useBankSyncProgressStore.getState().status).toBe('partial');
  });

  it('marks error when finish has only errors', () => {
    useBankSyncProgressStore.getState().finish({ imported: 0, reviews: 0, errors: ['fail'] });
    expect(useBankSyncProgressStore.getState().status).toBe('error');
  });

  it('dismiss returns to idle', () => {
    useBankSyncProgressStore.getState().fail('nope', 'link');
    useBankSyncProgressStore.getState().dismiss();
    expect(useBankSyncProgressStore.getState().status).toBe('idle');
    expect(useBankSyncProgressStore.getState().errors).toEqual([]);
  });
});
