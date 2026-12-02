import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StateMachine } from '../src/state.js';
import { Mutex } from '../src/locks.js';
import { Quarantine } from '../src/platform/quarantine.js';
import { countHalts, recordHalt } from '../src/platform/halts.js';
import { RestoreRules } from '../src/runtime/restore-rules.js';

let dir: string;
let pending: (() => Promise<unknown>)[] = [];
beforeEach(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
  dir = await mkdtemp(join(tmpdir(), 'bh-rules-'));
});
afterEach(async () => {
  await Promise.allSettled(pending.map((f) => f())); // fire-and-forget writes must land before the dir goes
  pending = [];
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const tick = () => new Promise((r) => setTimeout(r, 0));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function setup(opts: { state?: 'live' | 'bootstrapping' } = {}) {
  const sm = new StateMachine();
  sm.set(opts.state ?? 'live');
  const lock = new Mutex();
  const quarantine = new Quarantine(dir);
  pending.push(() => quarantine.settled());
  let settled = deferred();
  const http = {
    bound: { present: true, value: 0 } as { present: boolean; value?: number },
    state: { mutation_version: 0 } as { mutation_version?: number } | undefined,
    lastBlobBound() {
      return this.bound;
    },
    lastDatabaseState() {
      return this.state;
    },
  };
  const rules = new RestoreRules({
    sm,
    applyPhaseLock: lock,
    quarantine,
    halts: {
      record: (r) => {
        const p = recordHalt(dir, r);
        pending.push(() => p);
        return p;
      },
      count: (r, w) => countHalts(dir, r, w),
    },
    http,
    halt: async (r) => {
      sm.halt(r);
    },
    exit: (code, reason) => {
      sm.scheduleExit(code, reason);
    },
    settledAfterRestore: () => settled.promise,
  });
  return {
    sm,
    lock,
    quarantine,
    rules,
    http,
    settle: async () => {
      settled.resolve();
      await tick();
      settled = deferred();
    },
  };
}

const m = { id: 'r1', version: 9, op: 'transactions.add' };
const err = new Error('apply boom');

describe('RestoreRules — failure episode', () => {
  it('first failure (willQuarantine=false) ⇒ state restoring, episode open, no exit', async () => {
    const t = setup();
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, false);
    expect(t.sm.state).toBe('restoring');
    expect(t.sm.episode).toMatchObject({ priorState: 'live', applyDirty: true });
    expect(t.sm.scheduled).toBeNull();
    expect(t.quarantine.failures.seed().get('r1')).toEqual({ version: 9, precedingVersion: 8 });
  });

  it('second failure same preceding ⇒ no episode change; onQuarantined ⇒ exit 77 scheduled', async () => {
    const t = setup();
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, false);
    const before = structuredClone(t.sm.episode);
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, true);
    expect(t.sm.episode).toEqual(before);
    t.rules.onQuarantined(m, err);
    expect(t.sm.state).toBe('restoring');
    expect(t.sm.scheduled).toEqual({ code: 77, reason: 'quarantine' });
    await t.quarantine.settled();
    expect(t.quarantine.entries()[0]).toMatchObject({
      key: 'r1',
      error: { name: 'Error', message: 'apply boom' },
    });
    expect(t.quarantine.failures.seed().has('r1')).toBe(false);
    expect(await countHalts(dir, 'quarantine', 60_000)).toBe(1);
  });

  it('onQuarantined as upstream calls it ({id, version}, no op) ⇒ op from the willQuarantine failure (found by bench)', async () => {
    const t = setup();
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, false);
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, true);
    t.rules.onQuarantined({ id: m.id, version: m.version }, err);
    expect(t.quarantine.entries()[0]).toMatchObject({ key: 'r1', op: 'transactions.add' });
    // another key never inherits it (an undecodable payload has no op at all)
    await t.rules.onRemoteApplyFailed({ id: 'r2', version: 10 }, err, 'catch_up', 9, true);
    t.rules.onQuarantined({ id: 'r2', version: 10 }, err);
    expect(t.quarantine.entries().find((e) => e.key === 'r2')?.op).toBeUndefined();
  });

  it('priorState never overwritten by a second failure', async () => {
    const t = setup({ state: 'bootstrapping' });
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, false);
    await t.rules.onRemoteApplyFailed({ id: 'r2', version: 10 }, err, 'live', 9, false);
    await t.rules.beforeRestore({ reason: 'catchup_unsafe' });
    expect(t.sm.episode?.priorState).toBe('bootstrapping');
    t.rules.onRestoreCompleted();
    await t.settle();
    expect(t.sm.state).toBe('bootstrapping');
  });

  it('a failing failures.upsert ⇒ halt durable_write_failed and the hook rejects', async () => {
    const t = setup();
    vi.spyOn(t.quarantine.failures, 'upsert').mockRejectedValue(new Error('ENOSPC'));
    await expect(t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, false)).rejects.toThrow(
      'ENOSPC'
    );
    expect(t.sm.haltReason).toBe('durable_write_failed');
  });

  it('a failing quarantine.json write in onQuarantined ⇒ halt durable_write_failed', async () => {
    const t = setup();
    vi.spyOn(t.quarantine, 'upsert').mockRejectedValue(new Error('EIO'));
    t.rules.onQuarantined(m, err);
    await tick();
    expect(t.sm.haltReason).toBe('durable_write_failed');
    expect(t.sm.scheduled).toBeNull();
  });

  it('after a halt, onRemoteApplyFailed and onQuarantined write nothing and change no state', async () => {
    const t = setup();
    t.sm.halt('durable_write_failed');
    const upsert = vi.spyOn(t.quarantine.failures, 'upsert');
    const qUpsert = vi.spyOn(t.quarantine, 'upsert');
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, false);
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, true);
    t.rules.onQuarantined(m, err);
    await tick();
    expect(upsert).not.toHaveBeenCalled();
    expect(qUpsert).not.toHaveBeenCalled();
    expect(t.sm.episode).toBeNull();
    expect(t.sm.state).toBe('halted');
    expect(existsSync(join(dir, 'halts.log'))).toBe(false);
  });

  it('applyDirty at onopen ⇒ 77', async () => {
    const t = setup();
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, false);
    t.rules.onSocketOpenOrClose();
    expect(t.sm.scheduled).toEqual({ code: 77, reason: 'episode_unfinished' });
  });

  it('a completed restore clears applyDirty: onopen schedules nothing', async () => {
    const t = setup();
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, false);
    await t.rules.beforeRestore({ reason: 'catchup_unsafe' });
    t.rules.onRestoreCompleted();
    t.rules.onSocketOpenOrClose();
    expect(t.sm.scheduled).toBeNull();
  });
});

describe('RestoreRules — restore table', () => {
  it('beforeRestore out_of_band ⇒ 77 scheduled at once; the restore proceeds only after the lock', async () => {
    const t = setup();
    const release = await t.lock.acquire();
    let proceeded = false;
    const p = t.rules.beforeRestore({ reason: 'out_of_band' }).then(() => {
      proceeded = true;
    });
    expect(t.sm.state).toBe('restoring');
    expect(t.sm.scheduled).toEqual({ code: 77, reason: 'restore_out_of_band' });
    await tick();
    expect(proceeded).toBe(false);
    release();
    await p;
    expect(proceeded).toBe(true);
  });

  it('beforeRestore with no reason follows the out_of_band row and never waits for settled', async () => {
    const t = setup();
    await t.rules.beforeRestore({});
    expect(t.sm.scheduled?.code).toBe(77);
  });

  it('beforeRestore catchup_unsafe + settled ⇒ back to priorState', async () => {
    const t = setup();
    await t.rules.beforeRestore({ reason: 'catchup_unsafe' });
    expect(t.sm.state).toBe('restoring');
    t.rules.onRestoreCompleted();
    expect(t.sm.state).toBe('restoring');
    await t.settle();
    expect(t.sm.state).toBe('live');
    expect(t.sm.episode).toBeNull();
    expect(t.sm.scheduled).toBeNull();
    expect(await t.rules.countInproc24h()).toBe(1);
  });

  it('settled with applyDirty still set (restore never completed) ⇒ 77, not back to live', async () => {
    const t = setup();
    await t.rules.onRemoteApplyFailed(m, err, 'catch_up', 8, false);
    await t.rules.beforeRestore({ reason: 'catchup_unsafe' });
    await t.settle(); // no onRestoreCompleted
    expect(t.sm.scheduled).toEqual({ code: 77, reason: 'episode_unfinished' });
    expect(t.sm.state).toBe('restoring');
  });

  it('beforeRestore catchup_unsafe waits the apply-phase lock before the restore proceeds', async () => {
    const t = setup();
    const release = await t.lock.acquire();
    let proceeded = false;
    const p = t.rules.beforeRestore({ reason: 'catchup_unsafe' }).then(() => {
      proceeded = true;
    });
    await tick();
    expect(proceeded).toBe(false);
    release();
    await p;
    expect(proceeded).toBe(true);
    expect(t.sm.episode).toMatchObject({ priorState: 'live', applyDirty: false });
  });

  it('51st inproc in 24h ⇒ halt restore_loop', async () => {
    const t = setup();
    const ts = new Date().toISOString();
    await writeFile(
      join(dir, 'halts.log'),
      Array.from(
        { length: 50 },
        () => `${JSON.stringify({ ts, reason: 'restore_inproc' })}\n`
      ).join('')
    );
    await t.rules.beforeRestore({ reason: 'catchup_unsafe' });
    expect(t.sm.haltReason).toBe('restore_loop');
  });

  it('50th inproc in 24h ⇒ no halt', async () => {
    const t = setup();
    const ts = new Date().toISOString();
    await writeFile(
      join(dir, 'halts.log'),
      Array.from(
        { length: 49 },
        () => `${JSON.stringify({ ts, reason: 'restore_inproc' })}\n`
      ).join('')
    );
    await t.rules.beforeRestore({ reason: 'catchup_unsafe' });
    expect(t.sm.haltReason).toBeUndefined();
  });

  it('halt wins over a scheduled 77', async () => {
    const t = setup();
    t.rules.onQuarantined(m, err);
    expect(t.sm.scheduled?.code).toBe(77);
    t.http.bound = { present: false };
    t.http.state = { mutation_version: 4 };
    t.rules.onRestoreCompleted();
    await tick();
    expect(t.sm.haltReason).toBe('bootstrap_failed:unbound_blob');
    expect(t.sm.scheduled).toBeNull();
  });

  it('beforeRestore after a halt changes nothing', async () => {
    const t = setup();
    t.sm.halt('key_changed');
    await t.rules.beforeRestore({ reason: 'out_of_band' });
    expect(t.sm.state).toBe('halted');
    expect(t.sm.scheduled).toBeNull();
  });
});

describe('RestoreRules — onRestoreCompleted unbound-blob check', () => {
  it('no header and mutation_version 0 ⇒ nothing', () => {
    const t = setup();
    t.http.bound = { present: false };
    t.http.state = { mutation_version: 0 };
    t.rules.onRestoreCompleted();
    expect(t.sm.haltReason).toBeUndefined();
    expect(t.sm.scheduled).toBeNull();
  });

  it('no header and mutation_version null ⇒ exit 77 (transport), not unbound_blob', () => {
    const t = setup();
    t.http.bound = { present: false };
    t.http.state = { mutation_version: null as unknown as number };
    t.rules.onRestoreCompleted();
    expect(t.sm.haltReason).toBeUndefined();
    expect(t.sm.scheduled?.code).toBe(77);
  });

  it('no header and mutation_version missing ⇒ exit 77 (transport), not a halt', () => {
    const t = setup();
    t.http.bound = { present: false };
    t.http.state = {};
    t.rules.onRestoreCompleted();
    expect(t.sm.haltReason).toBeUndefined();
    expect(t.sm.scheduled).toEqual({ code: 77, reason: 'restore_state_unavailable' });
  });
});
