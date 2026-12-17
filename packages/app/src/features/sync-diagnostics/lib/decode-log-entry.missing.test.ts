import { describe, expect, it } from 'vitest';
import { decodeLogEntry } from './decode-log-entry';

describe('decodeLogEntry without a payload', () => {
  it('reports an entry with no encrypted payload as an error', async () => {
    const decoded = await decodeLogEntry(
      { id: 'm1', user_id: 'u1', version: 3, base_version: 2, timestamp: '2026-12-17T00:00:00Z' },
      null
    );
    expect(decoded).toMatchObject({
      version: 3,
      op: null,
      args: null,
      error: 'Missing encrypted payload',
    });
  });
});
