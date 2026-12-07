import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT } from '../src/exit-codes.js';
import { readExitInfo } from '../src/exit-info.js';
import { CRASH_POINTS, configureCrashPoints, crashAt } from '../src/crash-points.js';

describe('exit codes', () => {
  it('exit codes match the spec table', () => {
    expect(EXIT).toEqual({
      REORDERED_OR_DRAIN: 75,
      APPLY_THROW: 76,
      RESTORE: 77,
      RETRY_BOOTSTRAP: 78,
      CONFIG: 1,
      TERM: 143,
    });
  });
});

describe('readExitInfo', () => {
  it('an old-format or garbage exit-info reads as absent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exit-info-'));
    for (const body of ['{"code":"77","at":"x","reason":"r"}', '{"code":77}', '[]', 'null', '7']) {
      writeFileSync(join(dir, 'exit-info'), body);
      expect(readExitInfo(dir), body).toBeUndefined();
    }
    const ok = { code: 77, reason: 'r', at: 'x', uptime_s: 1 };
    writeFileSync(join(dir, 'exit-info'), JSON.stringify(ok));
    expect(readExitInfo(dir)).toEqual(ok);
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

  it('has the nine points in order and writes the real outbox size', () => {
    expect([...CRASH_POINTS]).toEqual([
      'snapshot_download',
      'create_database',
      'before_catchup_settled',
      'ws_before_apply',
      'after_ledger_intent',
      'after_ledger_queued_before_rename',
      'after_outbox_add_before_send',
      'after_send_before_ack',
      'in_dequeuing_save',
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'crash-'));
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    configureCrashPoints({ dir, point: 'after_send_before_ack' });
    crashAt('after_send_before_ack', 3);
    expect(JSON.parse(readFileSync(join(dir, 'exit-info'), 'utf8')).outbox_size).toBe(3);
  });

  it('does nothing when no point is configured', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    configureCrashPoints({ dir: tmpdir() });
    crashAt('ws_before_apply');
    expect(exit).not.toHaveBeenCalled();
  });
});
