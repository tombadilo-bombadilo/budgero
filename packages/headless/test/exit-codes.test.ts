import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT } from '../src/exit-codes.js';
import { CRASH_POINTS, configureCrashPoints, crashAt } from '../src/crash-points.js';

describe('exit codes', () => {
  it('exit codes match the spec table', () => {
    expect(EXIT).toEqual({
      RESTORE: 77,
      RETRY_BOOTSTRAP: 78,
      CONFIG: 1,
      TERM: 143,
    });
  });
});

describe('crashAt', () => {
  afterEach(() => vi.restoreAllMocks());

  it('exits 137 only at the configured point, writing exit-info first', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crash-'));
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    configureCrashPoints({ dir, point: 'create_database' });

    crashAt('snapshot_download');
    expect(exit).not.toHaveBeenCalled();

    crashAt('create_database');
    expect(exit).toHaveBeenCalledWith(137);
    const info = JSON.parse(readFileSync(join(dir, 'exit-info'), 'utf8'));
    expect(info).toEqual({
      code: 137,
      reason: 'crash_at:create_database',
      at: expect.any(String),
      uptime_s: expect.any(Number),
    });
    expect(typeof info.uptime_s).toBe('number');
  });

  it('has the four read-path points in order', () => {
    expect([...CRASH_POINTS]).toEqual([
      'snapshot_download',
      'create_database',
      'before_catchup_settled',
      'ws_before_apply',
    ]);
  });

  it('does nothing when no point is configured', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    configureCrashPoints({ dir: tmpdir() });
    crashAt('ws_before_apply');
    expect(exit).not.toHaveBeenCalled();
  });
});
