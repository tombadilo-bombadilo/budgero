import { toast } from 'sonner';
import {
  captureAppError,
  setStorageFullHandler,
  __resetErrorCaptureForTests,
} from '@shared/lib/analytics/error-capture';
import { captureScrubbedException } from '@shared/lib/analytics/track';
import { getErrorMessage, toastError } from '@shared/lib/errors';
import { requestPersistentStorage } from './storage-full';

vi.mock('@shared/lib/analytics/track', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/lib/analytics/track')>()),
  captureScrubbedException: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

/** What the runtime offline queue throws on a full disk (2026-12-08). */
function queueKeyError(): Error {
  return Object.assign(
    new Error('Offline queue key could not be stored; mutation was not persisted'),
    { cause: new DOMException('The quota has been exceeded.', 'QuotaExceededError') }
  );
}

function reports(): Record<string, unknown>[] {
  return vi.mocked(captureScrubbedException).mock.calls.map(([props]) => props);
}

function quotaError(): Error {
  return Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
}

describe('storage full', () => {
  afterEach(() => {
    setStorageFullHandler(null);
    __resetErrorCaptureForTests();
    vi.clearAllMocks();
  });

  it('reports storage-full once per page load, as a warning, and drops the follow-up storage errors', () => {
    const handler = vi.fn();
    setStorageFullHandler(handler);

    // One full-disk save fails in several layers: report save, queue ack,
    // local database persist, then the sync cursor warning.
    captureAppError(queueKeyError(), { source: 'mutation', component: 'mutation' });
    captureAppError(queueKeyError(), {
      source: 'runtime',
      component: 'SyncTransport',
      event: 'onmutationack_handler_failed',
      code: 'storage_error',
    });
    captureAppError(new DOMException('quota', 'QuotaExceededError'), {
      source: 'runtime',
      component: 'RuntimeContextFactory',
    });
    captureAppError(Object.assign(new Error('cursor'), { name: 'RuntimeWarning' }), {
      source: 'runtime',
      component: 'SyncTransport',
      code: 'storage_error',
    });

    expect(handler).toHaveBeenCalledTimes(3);
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).toMatchObject({
      error_code: 'quota_exceeded',
      $exception_level: 'warning',
    });

    // Unrelated failures are still reported.
    captureAppError(new TypeError('x is undefined'));
    expect(reports()).toHaveLength(2);
  });

  it('shows the storage-full text instead of the technical message', () => {
    const handler = vi.fn();
    setStorageFullHandler(handler);

    const message = getErrorMessage(queueKeyError(), 'Failed to save the question');
    expect(message).toMatch(/out of storage space/);
    expect(message).not.toMatch(/queue/i);
    expect(handler).toHaveBeenCalledTimes(1);

    expect(getErrorMessage(new Error('Name is required'))).toBe('Name is required');
  });

  it('shows only the storage-full notice, not a generic error toast', () => {
    const handler = vi.fn();
    setStorageFullHandler(handler);

    toastError('Failed to save transaction', queueKeyError());
    expect(handler).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();

    toastError('Failed to save transaction', new Error('Server said no'));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('tells the UI when a save fails because storage is full, also when wrapped', () => {
    const handler = vi.fn();
    setStorageFullHandler(handler);

    captureAppError(Object.assign(new Error('save failed'), { cause: quotaError() }));
    expect(handler).toHaveBeenCalledTimes(1);

    captureAppError(new Error('some other failure'));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('asks the browser to keep the data when it is not persistent yet', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    const persisted = vi.fn().mockResolvedValue(false);
    const original = Object.getOwnPropertyDescriptor(navigator, 'storage');
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { persist, persisted },
    });
    try {
      await expect(requestPersistentStorage()).resolves.toBe(true);
      expect(persist).toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(navigator, 'storage', original);
      else delete (navigator as { storage?: unknown }).storage;
    }
  });
});
