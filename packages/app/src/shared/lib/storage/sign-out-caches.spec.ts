import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearCachesForSignOut } from './sign-out-caches';

describe('clearCachesForSignOut', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the app files that make an offline start possible and deletes the rest', async () => {
    const remove = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('caches', {
      keys: () =>
        Promise.resolve([
          'workbox-precache-v2-https://my.budgero.app/',
          'wasm-runtime-assets',
          'transformers-cache',
          'anything-else',
        ]),
      delete: remove,
    });

    await clearCachesForSignOut();

    expect(remove.mock.calls.map(([name]) => name)).toEqual([
      'transformers-cache',
      'anything-else',
    ]);
  });
});
