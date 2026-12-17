import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndexedDBQueueStorage } from './storage';
import { masterPasswordStore } from '../key-vault/master-password-store';
import { OFFLINE_QUEUE_DEVICE_KEY_RECORD_KEY } from '../types/storage-keys';

function resetDeviceKeyDbCache(): void {
  (masterPasswordStore as unknown as { indexedDBStore: unknown }).indexedDBStore = null;
}

function quotaError(): DOMException {
  return new DOMException('The quota has been exceeded.', 'QuotaExceededError');
}

/**
 * IndexedDB on a full disk: reads work, every write transaction aborts with
 * QuotaExceededError. `seed` is what the stores already hold.
 */
function stubFullIndexedDB(seed: Map<string, unknown>): void {
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: vi.fn(),
    transaction: (_store: string, mode: string) => {
      const tx = {
        error: null as DOMException | null,
        oncomplete: null as null | (() => void),
        onabort: null as null | (() => void),
        onerror: null as null | (() => void),
        objectStore: () => ({
          get: (key: string) => {
            const req = {
              result: seed.get(key),
              error: null,
              onsuccess: null as null | (() => void),
              onerror: null as null | (() => void),
            };
            queueMicrotask(() => req.onsuccess?.());
            return req;
          },
          put: () => ({}),
          add: () => ({}),
          delete: () => ({}),
        }),
      };
      if (mode === 'readwrite') {
        queueMicrotask(() => {
          tx.error = quotaError();
          tx.onabort?.();
        });
      }
      return tx;
    },
  };
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request = {
        result: db,
        error: null,
        onupgradeneeded: null as null | (() => void),
        onsuccess: null as null | (() => void),
        onerror: null as null | (() => void),
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
  resetDeviceKeyDbCache();
}

const mutation = {
  id: 'm1',
  baseVersion: 1,
  op: 'reports.save',
  args: {},
  timestamp: new Date('2026-12-08T08:06:00.000Z'),
  spaceId: 's1',
};

/** The error or any error in its cause chain is a QuotaExceededError. */
function isQuota(error: unknown): boolean {
  for (let e = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    if ((e as { name?: unknown }).name === 'QuotaExceededError') return true;
  }
  return false;
}

describe('offline queue on a full device', () => {
  afterEach(() => {
    resetDeviceKeyDbCache();
    vi.unstubAllGlobals();
  });

  // 2026-12-08: the first save on a full disk failed with a plain "encryption
  // unavailable" Error, so the app could not tell the user storage was full.
  it('keeps QuotaExceededError as the cause when the queue key cannot be stored', async () => {
    stubFullIndexedDB(new Map());
    const failure = await new IndexedDBQueueStorage().save('s1', [mutation]).catch((e) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(isQuota(failure)).toBe(true);
  });

  it('rejects with QuotaExceededError when the queue itself cannot be written', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    stubFullIndexedDB(new Map([[OFFLINE_QUEUE_DEVICE_KEY_RECORD_KEY, key]]));
    const failure = await new IndexedDBQueueStorage().save('s1', [mutation]).catch((e) => e);
    expect(isQuota(failure)).toBe(true);
  });
});
