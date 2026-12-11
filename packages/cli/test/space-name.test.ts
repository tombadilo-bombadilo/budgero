import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readMeta, refreshSpaceName } from '../src/profile.js';
import { BUNDLE, makeProfile, tempHome } from './helpers.js';

describe('refreshSpaceName', () => {
  let cleanup: () => void;
  beforeEach(() => {
    ({ cleanup } = tempHome());
  });
  afterEach(() => cleanup());

  const answer = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it('takes the name the space has now and stores it', async () => {
    const { dir, meta } = makeProfile();
    const fetcher = answer([{ space_id: 'space-1', display_name: 'Renamed home' }]);
    const next = await refreshSpaceName(dir, meta, fetcher as unknown as typeof fetch);
    expect(next.spaceName).toBe('Renamed home');
    expect(readMeta('default').meta.spaceName).toBe('Renamed home');
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BUNDLE.apiUrl}/budget-spaces`);
    expect((init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${BUNDLE.accessKey}`
    );
  });

  it('keeps the stored name when the server is unreachable or answers an error', async () => {
    const { dir, meta } = makeProfile();
    const down = vi.fn(async () => {
      throw new Error('offline');
    });
    expect((await refreshSpaceName(dir, meta, down as unknown as typeof fetch)).spaceName).toBe(
      'Household'
    );
    const refused = answer({ error: 'invalid_access_key' }, 401);
    expect((await refreshSpaceName(dir, meta, refused as unknown as typeof fetch)).spaceName).toBe(
      'Household'
    );
    expect(readMeta('default').meta.spaceName).toBe('Household');
  });
});
