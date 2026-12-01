import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

describe('testCursorConnection', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('returns models from the bridge', async () => {
    vi.doMock('@shared/lib/clerk-token-manager', () => ({
      getGlobalToken: vi.fn(async () => 'jwt-token'),
    }));

    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ models: ['composer-2.5', 'auto'] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    ) as unknown as typeof fetch;

    const { testCursorConnection } = await import('./cursor-bridge-client');
    const result = await testCursorConnection('cursor-key');
    expect(result.success).toBe(true);
    expect(result.models).toEqual(['composer-2.5', 'auto']);
    expect(globalThis.fetch).toHaveBeenCalled();
    const init = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as
      RequestInit | undefined;
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer jwt-token');
    expect(headers.get('X-Cursor-Api-Key')).toBe('cursor-key');
  });

  it('fails without an API key', async () => {
    const { testCursorConnection } = await import('./cursor-bridge-client');
    const result = await testCursorConnection('  ');
    expect(result.success).toBe(false);
  });
});
