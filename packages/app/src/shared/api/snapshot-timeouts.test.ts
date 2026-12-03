import { describe, expect, it } from 'vitest';
import { snapshotUploadTimeoutMs } from './api-client';

describe('snapshotUploadTimeoutMs', () => {
  it('gives a small snapshot a minute', () => {
    expect(snapshotUploadTimeoutMs(150_000)).toBeGreaterThanOrEqual(60_000);
    expect(snapshotUploadTimeoutMs(150_000)).toBeLessThan(70_000);
  });

  it('gives the 1.8 MB import of 2026-12-03 well over the 15 s it was cut off at', () => {
    expect(snapshotUploadTimeoutMs(1_840_638)).toBeGreaterThan(110_000);
  });

  it('never exceeds the server allowance of 10 minutes', () => {
    expect(snapshotUploadTimeoutMs(200 * 1024 * 1024)).toBe(600_000);
  });
});
