import { act, render, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUiStore } from '@shared/store/useUiStore';
import { RateResync } from './RateResync';

const mocks = vi.hoisted(() => ({
  ready: { value: true },
  refreshOfficialRates: vi.fn(),
  resyncPendingConversions: vi.fn(),
  revalueAccounts: vi.fn(),
  prepareDerivedUpload: vi.fn(),
  publishDerivedData: vi.fn(),
  invalidateQueries: vi.fn(),
  getResyncRatesOnReconnect: vi.fn(),
}));
const cache = vi.hoisted(() => ({ listeners: new Set<(event: unknown) => void>() }));
const queryClient = {
  invalidateQueries: mocks.invalidateQueries,
  getQueryCache: () => ({
    subscribe: (listener: (event: unknown) => void) => {
      cache.listeners.add(listener);
      return () => cache.listeners.delete(listener);
    },
  }),
};
/** What the query cache reports when a query is invalidated or has loaded again. */
const emit = (root: string, action: 'invalidate' | 'success' | 'fetch') =>
  act(() => {
    for (const listener of cache.listeners) {
      listener({
        type: 'updated',
        query: { queryKey: [root, 'space-a', 1] },
        action: { type: action },
      });
    }
  });
/** A saved change: the accounts queries are invalidated and load again. */
const ledgerChanged = () => {
  emit('accounts', 'invalidate');
  emit('accounts', 'fetch');
  emit('accounts', 'success');
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
const services = { currency: mocks, userMeta: mocks };
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => queryClient }));
vi.mock('@shared/runtime/global', () => ({
  getRuntime: () => ({
    services: () => services,
    servicesReady: () => mocks.ready.value,
    getActiveSpaceId: () => useUiStore.getState().selectedBudget?.SpaceID,
    prepareDerivedUpload: mocks.prepareDerivedUpload,
    publishDerivedData: mocks.publishDerivedData,
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.ready.value = true;
  window.localStorage.clear();
  mocks.refreshOfficialRates.mockResolvedValue(undefined);
  mocks.resyncPendingConversions.mockResolvedValue(0);
  mocks.revalueAccounts.mockResolvedValue(0);
  mocks.prepareDerivedUpload.mockResolvedValue(true);
  mocks.publishDerivedData.mockResolvedValue(true);
  mocks.getResyncRatesOnReconnect.mockReturnValue(true);
  useUiStore.setState({
    selectedBudget: {
      ID: 1,
      SpaceID: 'space-a',
      Name: 'A',
      DisplayCurrency: 'USD',
      BadgeIcon: '',
      NumberFormat: '$1,096.56',
      RtaMode: 'cumulative',
    },
  });
});
afterEach(cleanup);

it('continues reconciliation after a provider failure and retries refresh on reconnect', async () => {
  mocks.refreshOfficialRates.mockRejectedValueOnce(new Error('provider unavailable'));
  mocks.revalueAccounts.mockResolvedValue(1);
  render(<RateResync />);
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  expect(mocks.resyncPendingConversions).toHaveBeenCalledWith(1);
  expect(mocks.revalueAccounts).toHaveBeenCalledWith(1);
  expect(window.localStorage.length).toBe(0);
  act(() => window.dispatchEvent(new Event('online')));
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledTimes(2));
  expect(mocks.refreshOfficialRates).toHaveBeenCalledTimes(2);
});

it('refreshes another space with the same budget ID without remounting', async () => {
  render(<RateResync />);
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  act(() =>
    useUiStore.setState({
      selectedBudget: { ...useUiStore.getState().selectedBudget!, SpaceID: 'space-b', Name: 'B' },
    })
  );
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledTimes(2));
  expect(mocks.refreshOfficialRates).toHaveBeenCalledTimes(2);
  expect(window.localStorage.getItem('budgero:official-rate-refresh:space-a:1')).not.toBeNull();
  expect(window.localStorage.getItem('budgero:official-rate-refresh:space-b:1')).not.toBeNull();
});

it('keeps the daily limit across remounts but still reconciles cached rates', async () => {
  const view = render(<RateResync />);
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  view.unmount();
  render(<RateResync />);
  await waitFor(() => expect(mocks.revalueAccounts).toHaveBeenCalledTimes(2));
  expect(mocks.refreshOfficialRates).toHaveBeenCalledOnce();
  expect(mocks.resyncPendingConversions).toHaveBeenCalledTimes(2);
});

it('does not mark a refresh complete before persistence succeeds', async () => {
  mocks.publishDerivedData.mockRejectedValueOnce(new Error('storage unavailable'));
  render(<RateResync />);
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  expect(window.localStorage.length).toBe(0);
  act(() => window.dispatchEvent(new Event('online')));
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledTimes(2));
  expect(mocks.refreshOfficialRates).toHaveBeenCalledTimes(2);
});

it('discards an old space’s completion after switching spaces during a refresh', async () => {
  let finishOldRefresh!: () => void;
  mocks.refreshOfficialRates.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishOldRefresh = resolve;
      })
  );
  render(<RateResync />);
  await waitFor(() => expect(mocks.refreshOfficialRates).toHaveBeenCalledOnce());
  act(() =>
    useUiStore.setState({
      selectedBudget: { ...useUiStore.getState().selectedBudget!, SpaceID: 'space-b' },
    })
  );
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  await act(async () => finishOldRefresh());
  expect(mocks.refreshOfficialRates).toHaveBeenCalledTimes(2);
  expect(mocks.resyncPendingConversions).toHaveBeenCalledOnce();
  expect(mocks.publishDerivedData).toHaveBeenCalledOnce();
  expect(window.localStorage.getItem('budgero:official-rate-refresh:space-a:1')).toBeNull();
});

it('respects the opt-out for pending conversions while refreshing balances', async () => {
  mocks.getResyncRatesOnReconnect.mockReturnValue(false);
  render(<RateResync />);
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  expect(mocks.resyncPendingConversions).not.toHaveBeenCalled();
  expect(mocks.revalueAccounts).toHaveBeenCalledWith(1);
});

it('trues the accounts up once after a ledger change, without an upload', async () => {
  render(<RateResync />);
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  expect(mocks.revalueAccounts).toHaveBeenCalledTimes(1);

  mocks.revalueAccounts.mockResolvedValueOnce(1);
  mocks.invalidateQueries.mockClear();
  ledgerChanged();
  ledgerChanged();
  emit('transactions', 'invalidate');
  await waitFor(() => expect(mocks.revalueAccounts).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['readyToAssign'] })
  );
  expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['accounts'] });

  // The accounts load again after that refresh: one more look, nothing to do, then rest.
  mocks.invalidateQueries.mockClear();
  emit('accounts', 'success');
  await waitFor(() => expect(mocks.revalueAccounts).toHaveBeenCalledTimes(3));
  await settle();
  expect(mocks.revalueAccounts).toHaveBeenCalledTimes(3);
  expect(mocks.invalidateQueries).not.toHaveBeenCalled();
  expect(mocks.publishDerivedData).toHaveBeenCalledOnce();
  expect(mocks.resyncPendingConversions).toHaveBeenCalledOnce();
});

it('lets the daily run go first: a change during it is trued up right after', async () => {
  let finishRefresh!: () => void;
  mocks.refreshOfficialRates.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishRefresh = resolve;
      })
  );
  render(<RateResync />);
  await waitFor(() => expect(mocks.refreshOfficialRates).toHaveBeenCalledOnce());
  ledgerChanged();
  await settle();
  expect(mocks.revalueAccounts).not.toHaveBeenCalled();

  await act(async () => finishRefresh());
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  await waitFor(() => expect(mocks.revalueAccounts).toHaveBeenCalledTimes(2));
});

it('ignores other queries and survives a failed true-up', async () => {
  render(<RateResync />);
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  emit('transactions', 'invalidate');
  emit('readyToAssign', 'success');
  emit('accounts', 'fetch');
  await settle();
  expect(mocks.revalueAccounts).toHaveBeenCalledTimes(1);

  mocks.revalueAccounts.mockRejectedValueOnce(new Error('no rate'));
  ledgerChanged();
  await waitFor(() => expect(mocks.revalueAccounts).toHaveBeenCalledTimes(2));
  ledgerChanged();
  await waitFor(() => expect(mocks.revalueAccounts).toHaveBeenCalledTimes(3));
});

it('starts the daily run after the budget is unlocked, on the first ledger event', async () => {
  mocks.ready.value = false;
  render(<RateResync />);
  await settle();
  expect(mocks.refreshOfficialRates).not.toHaveBeenCalled();

  // Still locked: nothing can run.
  ledgerChanged();
  await settle();
  expect(mocks.revalueAccounts).not.toHaveBeenCalled();

  // Unlocked: the accounts load, and the whole daily run goes first (with its upload).
  mocks.ready.value = true;
  mocks.revalueAccounts.mockResolvedValueOnce(1);
  ledgerChanged();
  await waitFor(() => expect(mocks.publishDerivedData).toHaveBeenCalledOnce());
  expect(mocks.refreshOfficialRates).toHaveBeenCalledOnce();
  expect(mocks.resyncPendingConversions).toHaveBeenCalledWith(1);
});

it('waits until this device has caught up: no rates, no upload from an old copy', async () => {
  vi.useFakeTimers();
  try {
    mocks.prepareDerivedUpload.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    render(<RateResync />);
    await vi.advanceTimersByTimeAsync(2_900);
    expect(mocks.prepareDerivedUpload).toHaveBeenCalledTimes(1);
    expect(mocks.refreshOfficialRates).not.toHaveBeenCalled();
    expect(mocks.revalueAccounts).not.toHaveBeenCalled();
    expect(mocks.publishDerivedData).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3_000 + 6_000);
    expect(mocks.prepareDerivedUpload).toHaveBeenCalledTimes(3);
    expect(mocks.publishDerivedData).toHaveBeenCalledOnce();
    expect(window.localStorage.getItem('budgero:official-rate-refresh:space-a:1')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(mocks.publishDerivedData).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('tries again when another device published first, and marks the day only then', async () => {
  vi.useFakeTimers();
  try {
    mocks.publishDerivedData.mockResolvedValueOnce(false);
    render(<RateResync />);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.publishDerivedData).toHaveBeenCalledOnce();
    expect(window.localStorage.length).toBe(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.publishDerivedData).toHaveBeenCalledTimes(2);
    expect(window.localStorage.length).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});
