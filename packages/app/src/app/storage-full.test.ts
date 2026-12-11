import {
  captureAppError,
  setStorageFullHandler,
  __resetErrorCaptureForTests,
} from '@shared/lib/analytics/error-capture';
import { requestPersistentStorage } from './storage-full';

function quotaError(): Error {
  return Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
}

describe('storage full', () => {
  afterEach(() => {
    setStorageFullHandler(null);
    __resetErrorCaptureForTests();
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
