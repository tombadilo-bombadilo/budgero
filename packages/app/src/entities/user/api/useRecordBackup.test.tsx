import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useRecordBackup } from './useAuth';

const post = vi.hoisted(() => vi.fn());
vi.mock('@shared/hooks/useApiClient', () => ({ useApiClient: () => ({ post }) }));

class FakeApiError extends Error {
  constructor(public status: number) {
    super(`HTTP ${status}`);
    this.name = 'ApiError';
  }
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient();
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useRecordBackup', () => {
  beforeEach(() => {
    post.mockReset();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => vi.useRealTimers());

  it('sends the record again when the first try never reached the server', async () => {
    post
      .mockRejectedValueOnce(new FakeApiError(0))
      .mockResolvedValue({ last_user_db_backup: '2026-12-03T16:09:18Z' });
    const { result } = renderHook(() => useRecordBackup(), { wrapper });
    let done: Promise<unknown> = Promise.resolve();
    act(() => {
      done = result.current.mutateAsync();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    await expect(done).resolves.toBeDefined();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('gives up after three tries', async () => {
    post.mockRejectedValue(new FakeApiError(0));
    const { result } = renderHook(() => useRecordBackup(), { wrapper });
    let done: Promise<unknown> = Promise.resolve();
    act(() => {
      done = result.current.mutateAsync().catch((e: unknown) => e);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    await expect(done).resolves.toBeInstanceOf(FakeApiError);
    expect(post).toHaveBeenCalledTimes(3);
  });

  it('does not repeat a record the server refused', async () => {
    post.mockRejectedValue(new FakeApiError(403));
    const { result } = renderHook(() => useRecordBackup(), { wrapper });
    let done: Promise<unknown> = Promise.resolve();
    act(() => {
      done = result.current.mutateAsync().catch((e: unknown) => e);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    await done;
    expect(post).toHaveBeenCalledTimes(1);
  });
});
