import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const trackSubscriptionCanceled = vi.fn();
const cancel = vi.fn(async (_body?: unknown) => undefined);

vi.mock('@shared/lib/analytics/analytics', () => ({ trackSubscriptionCanceled }));
vi.mock('@entities/user/api/useAuth', () => ({
  useProfile: () => ({ data: { subscription_id: null }, isLoading: false }),
}));
vi.mock('@shared/hooks/useConnectivity', () => ({
  useConnectivity: () => ({ lastChecked: 1, apiReachable: true, clerkToken: true }),
}));
vi.mock('@features/subscription/api/useSubscription', () => {
  const mutation = () => ({ isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() });
  return {
    useSubscriptionDetails: () => ({ data: undefined }),
    useSubscriptionInvoices: () => ({ data: undefined, isLoading: false }),
    useSubscriptionPlans: () => ({ data: undefined }),
    useCancelSubscription: () => ({ isPending: false, mutateAsync: cancel }),
    useResumeSubscription: mutation,
    useUpdateSubscriptionPlan: mutation,
    useCustomerPortal: mutation,
    useCreateCheckout: mutation,
  };
});

vi.mock('@features/subscription/api/usePlayBilling', () => ({
  usePlayBilling: () => ({ inApp: false, plans: [], purchase: {}, manage: {} }),
}));

const { useSubscriptionViewModel } = await import('./useSubscriptionViewModel');

async function cancelWith(reason: 'other' | 'too_expensive', note?: string) {
  const { result } = renderHook(() => useSubscriptionViewModel());
  act(() => {
    result.current.setCancelReason(reason);
    if (note !== undefined) result.current.setCancelReasonNotes(note);
  });
  await act(async () => {
    await result.current.handleCancelSubscription();
  });
  return result;
}

describe('cancel subscription request and analytics', () => {
  beforeEach(() => {
    trackSubscriptionCanceled.mockClear();
    cancel.mockClear();
  });

  it('sends the reason and the trimmed note to the server and to analytics', async () => {
    const result = await cancelWith('other', '  My bank Foo Ltd is too slow  ');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel.mock.calls[0][0]).toMatchObject({
      reason: 'other',
      note: 'My bank Foo Ltd is too slow',
    });
    expect(trackSubscriptionCanceled).toHaveBeenCalledWith('other', 'My bank Foo Ltd is too slow');
    expect(result.current.showCancelDialog).toBe(false);
    expect(result.current.cancelReasonNotes).toBe('');
  });

  it('sends an empty note when none was written', async () => {
    await cancelWith('too_expensive');
    expect(cancel.mock.calls[0][0]).toMatchObject({ reason: 'too_expensive', note: '' });
    expect(trackSubscriptionCanceled).toHaveBeenCalledWith('too_expensive', '');
  });

  it('caps the note sent to the server at 2000 characters', async () => {
    await cancelWith('other', 'é'.repeat(2500));
    const body = cancel.mock.calls[0][0] as { note: string };
    expect(Array.from(body.note)).toHaveLength(2000);
  });

  it('tracks nothing when the cancel fails', async () => {
    cancel.mockRejectedValueOnce(new Error('nope'));
    const { result } = renderHook(() => useSubscriptionViewModel());
    act(() => result.current.setCancelReason('too_expensive'));
    await act(async () => {
      await expect(result.current.handleCancelSubscription()).rejects.toThrow('nope');
    });
    expect(trackSubscriptionCanceled).not.toHaveBeenCalled();
  });
});
