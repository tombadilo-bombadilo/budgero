import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MutationPayload, MutationSpec } from '@budgero/runtime';
import { Mutex } from '../src/locks.js';
import { StateMachine, type ExitCode } from '../src/state.js';
import { Ledger } from '../src/platform/ledger.js';
import { OutboxWriteError } from '../src/platform/queue-storage.js';
import { Verdicts } from '../src/writes/verdict.js';
import { bodyHash, keyRef } from '../src/writes/canonical.js';
import { WriteEngine, type WriteRequest } from '../src/writes/engine.js';

let dir: string;
let sm: StateMachine;
let ledger: Ledger;
let verdicts: Verdicts;
let applyPhaseLock: Mutex;
let diag: {
  cursor: number;
  catchUpInProgress: boolean;
  pendingCount: number;
  connected: boolean;
  receiveIdle: boolean;
};
let blob: boolean;
let blocking: boolean;
let latch: ReturnType<typeof vi.fn<() => void>>;
let exits: [ExitCode, string][];
let halts: string[];
let specs: MutationSpec[];
/** Per op name: what the fake pipeline does (default: prepare, enqueue, return a result). */
let behaviour: Record<string, 'prepare_throw' | 'apply_throw' | 'outbox_throw' | undefined>;
let engine: WriteEngine;

const entry = (spec: MutationSpec): MutationPayload => ({
  id: spec.idempotencyKey!,
  v: 1,
  op: spec.op,
  args: spec.payload,
  baseVersion: 0,
  timestamp: new Date(),
  spaceId: 's1',
});

async function run(spec: MutationSpec, onPrepared: () => void): Promise<{ result: unknown }> {
  specs.push(spec);
  const b = behaviour[spec.op];
  if (b === 'prepare_throw') throw new Error('prepare failed');
  onPrepared();
  if (b === 'apply_throw') throw new Error('apply failed');
  await verdicts.onEnqueued(entry(spec)); // the outbox hook: ledger queued before the rename
  if (b === 'outbox_throw') throw new OutboxWriteError(new Error('ENOSPC'));
  return { result: `res:${spec.op}` };
}

const ack = async (i: number, version: number, key = 'key-0000000000000001') => {
  const id = ledger.byKey(key)!.ops[i]!.opId;
  verdicts.onMutationAck(id, version);
  await verdicts.onDequeued(id, 'ack');
};
const until = async (cond: () => boolean) => {
  for (let n = 0; n < 200 && !cond(); n++) await new Promise((r) => setTimeout(r, 1));
  expect(cond()).toBe(true);
};
const req = (
  ops: string[],
  key = 'key-0000000000000001',
  creates: boolean[] = []
): WriteRequest => ({
  key,
  method: 'POST',
  path: '/v1/x',
  body: { ops },
  ops: ops.map((op, i) => ({ op, args: { n: i }, create: creates[i] ?? false })),
});
const rec = (key = 'key-0000000000000001') => ledger.byKey(key);
/** A later request never gets past the global write lock (it would answer 503 at once otherwise). */
const writeLockHeld = async () => {
  let done = false;
  void engine.execute(req(['z'], 'key-0000000000000009')).then(() => {
    done = true;
  });
  await new Promise((r) => setTimeout(r, 20));
  return !done;
};
/** The n-th ledger upsert (1-based) updates memory and then rejects, as a full disk would. */
const failUpsert = (n: number) => {
  const orig = ledger.upsert.bind(ledger);
  let calls = 0;
  vi.spyOn(ledger, 'upsert').mockImplementation((r) =>
    ++calls === n
      ? orig(r).then(() => {
          throw new Error('ENOSPC');
        })
      : orig(r)
  );
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bh-engine-'));
  sm = new StateMachine();
  sm.state = 'live';
  ledger = new Ledger(dir, () => false);
  latch = vi.fn<() => void>();
  exits = [];
  halts = [];
  specs = [];
  behaviour = {};
  const exit = (code: ExitCode, reason: string) => {
    if (sm.scheduleExit(code, reason)) exits.push([code, reason]);
  };
  verdicts = new Verdicts({
    ledger,
    sm,
    onReordered: () => {
      latch();
      exit(75, 'reordered');
    },
  });
  applyPhaseLock = new Mutex();
  diag = {
    cursor: 10,
    catchUpInProgress: false,
    pendingCount: 0,
    connected: true,
    receiveIdle: true,
  };
  blob = true;
  blocking = false;
  engine = build();
});
/** An engine over the current sm/ledger/verdicts (called again after a simulated restart). */
function build(): WriteEngine {
  return new WriteEngine(deps());
}
function deps(): ConstructorParameters<typeof WriteEngine>[0] {
  const exit = (code: ExitCode, reason: string) => {
    if (sm.scheduleExit(code, reason)) exits.push([code, reason]);
  };
  return {
    sm,
    ledger,
    verdicts,
    applyPhaseLock,
    dir,
    outbox: () => 0,
    quarantine: { blocking: () => blocking },
    diagnostics: () => diag,
    blobCheckPassed: () => blob,
    run,
    exit,
    halt: async (r) => {
      halts.push(r);
      sm.halt(r as never);
    },
  };
}
afterEach(async () => {
  vi.useRealTimers();
  await ledger.chain.settled();
  await rm(dir, { recursive: true, force: true });
});

describe('WriteEngine gate', () => {
  const cases: [string, () => void, string][] = [
    [
      'not live',
      () => {
        sm.state = 'restoring';
      },
      'not_ready',
    ],
    [
      'catch-up running',
      () => {
        diag.catchUpInProgress = true;
      },
      'not_ready',
    ],
    [
      'pending outbox',
      () => {
        diag.pendingCount = 1;
      },
      'pending',
    ],
    [
      'disconnected',
      () => {
        diag.connected = false;
      },
      'not_ready',
    ],
    [
      'receive busy',
      () => {
        diag.receiveIdle = false;
      },
      'not_ready',
    ],
    [
      'blob check not passed',
      () => {
        blob = false;
      },
      'not_ready',
    ],
    [
      'quarantine blocking',
      () => {
        blocking = true;
      },
      'quarantine_pending',
    ],
  ];
  for (const [name, close, error] of cases) {
    it(`gate closed (${name}) => 503 ${error}, no ledger record`, async () => {
      close();
      const r = await engine.execute(req(['a']));
      expect(r).toEqual({ status: 503, body: { error } });
      expect(rec()).toBeUndefined();
      expect(applyPhaseLock.held).toBe(false);
    });
  }

  it('6th 76 in 10 min => 429', async () => {
    const now = Date.now();
    const line = (reason: string, agoMs: number) =>
      JSON.stringify({ ts: new Date(now - agoMs).toISOString(), reason });
    const lines = [1, 2, 3, 4, 5].map((n) => line('apply_throw', n * 60_000));
    await writeFile(
      join(dir, 'halts.log'),
      `${[...lines, line('apply_throw', 20 * 60_000), line('restore_inproc', 1000)].join('\n')}\n`
    );
    behaviour.a = 'prepare_throw'; // answers at once once past the gate
    expect((await engine.execute(req(['a']))).status).toBe(422); // 5 in the window: allowed
    await writeFile(
      join(dir, 'halts.log'),
      `${[...lines, line('apply_throw', 1000)].join('\n')}\n`
    );
    expect(await engine.execute(req(['a'], 'key-0000000000000002'))).toEqual({
      status: 429,
      body: { error: 'rebuild_window' },
    });
    expect(rec('key-0000000000000002')).toBeUndefined();
  });
});

describe('WriteEngine execution', () => {
  it('after_ledger_intent fires once, after the intent record and before any op; outbox size passed', async () => {
    const { configureCrashPoints } = await import('../src/crash-points.js');
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    configureCrashPoints({ dir, point: 'after_ledger_intent' });
    engine = new WriteEngine({ ...(engine as any).d, outbox: () => 4 });
    const p = engine.execute(req(['a']));
    await until(() => rec()?.ops[0]?.state === 'queued');
    expect(exit).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(await (await import('node:fs/promises')).readFile(join(dir, 'exit-info'), 'utf8'))
    ).toMatchObject({ reason: 'crash_at:after_ledger_intent', outbox_size: 4 });
    await ack(0, 11);
    await p;
    configureCrashPoints({ dir });
  });

  it('zero ops => 422 schema body, no record', async () => {
    expect(await engine.execute(req([]))).toEqual({
      status: 422,
      body: { error: 'schema', field: 'body' },
    });
    expect(rec()).toBeUndefined();
    expect(specs).toHaveLength(0);
  });

  it('happy path: intent then queued then acked; 200 with result', async () => {
    const p = engine.execute(req(['a']));
    await until(() => rec()?.ops[0]?.state === 'queued' && !applyPhaseLock.held); // released before any ack
    expect(rec()!.base).toBe(10);
    await ack(0, 11);
    const r = await p;
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      results: ['res:a'],
      mutationIds: [rec()!.ops[0]!.opId],
      ops: [{ state: 'acked', version: 11 }],
    });
    expect(exits).toEqual([]);
  });

  it('op passed to the pipeline carries idempotencyKey=opId and no mutationId', async () => {
    const p = engine.execute(req(['a']));
    await until(() => specs.length === 1);
    expect(specs[0]).toEqual({ op: 'a', payload: { n: 0 }, idempotencyKey: rec()!.ops[0]!.opId });
    expect(specs[0]!.mutationId).toBeUndefined();
    await ack(0, 11);
    await p;
  });

  it('base = max(cursor, highest own ack)', async () => {
    verdicts.onMutationAck('someone-else-earlier', 14); // own ack whose cursor update has not landed yet
    const p = engine.execute(req(['a']));
    await until(() => rec()?.ops[0]?.state === 'queued');
    expect(rec()!.base).toBe(14);
    await ack(0, 15);
    expect((await p).status).toBe(200);
  });

  it('prepare throw on op 2 of 2 => op 2 failed, 200 partial after op 1 acks, no exit', async () => {
    behaviour.b = 'prepare_throw';
    const p = engine.execute(req(['a', 'b']));
    await until(() => rec()?.ops[1]?.state === 'failed');
    expect(sm.state).toBe('live');
    await ack(0, 11);
    const r = await p;
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ partial: true, ops: [{ state: 'acked' }, { state: 'failed' }] });
    expect(rec()!.partial).toBe(true);
    expect(exits).toEqual([]);
  });

  it('prepare throw on op 1 => 422 failed, later ops skipped, no exit', async () => {
    behaviour.a = 'prepare_throw';
    const r = await engine.execute(req(['a', 'b']));
    expect(r.status).toBe(422);
    expect(rec()!.ops.map((o) => o.state)).toEqual(['failed', 'skipped']);
    expect(exits).toEqual([]);
    expect(sm.state).toBe('live');
  });

  it('apply throw on op 1 => 422 failed, restoring at once, exit 76 scheduled, write lock never released', async () => {
    behaviour.a = 'apply_throw';
    const states: string[] = [];
    sm.onStateChange((s) => states.push(s));
    const r = await engine.execute(req(['a', 'b']));
    expect(r.status).toBe(422);
    expect(states[0]).toBe('restoring');
    expect(sm.reason).toBe('apply_throw');
    expect(exits).toEqual([[76, 'apply_throw']]);
    expect(await readFile(join(dir, 'halts.log'), 'utf8')).toContain('"reason":"apply_throw"'); // counted for the 429 window
    expect(rec()!.ops.map((o) => o.state)).toEqual(['failed', 'skipped']);
    // the global write lock is kept: a later request never reaches decide()
    let second = false;
    void engine.execute(req(['a'], 'key-0000000000000002')).then(() => {
      second = true;
    });
    await new Promise((r2) => setTimeout(r2, 20));
    expect(second).toBe(false);
  });

  it('apply throw, then the failure ledger write rejects => exit 76 still scheduled, write lock held', async () => {
    behaviour.a = 'apply_throw';
    failUpsert(2); // 1 = intent, 2 = failed/skipped
    const r = await engine.execute(req(['a', 'b']));
    expect(r.status).toBe(422);
    expect(exits).toEqual([[76, 'apply_throw']]);
    expect(await writeLockHeld()).toBe(true);
  });

  it('outbox write failure, then the ledger write rejects => halt outbox_write_failed; retries still answered', async () => {
    behaviour.a = 'outbox_throw';
    failUpsert(2);
    const r = await engine.execute(req(['a']));
    expect(r).toMatchObject({ status: 202, body: { status: 'unknown' } });
    expect(halts).toEqual(['outbox_write_failed']);
    // a halt never exits: the write lock is released, the same key answers from the record, a new key 503
    expect(await engine.execute(req(['a']))).toMatchObject({
      status: 202,
      body: { status: 'unknown' },
    });
    expect(await engine.execute(req(['a'], 'key-0000000000000002'))).toEqual({
      status: 503,
      body: { error: 'not_ready' },
    });
    expect(specs).toHaveLength(1);
  });

  it('apply throw on op 2 => 200 partial after op 1 ack, exit 76', async () => {
    behaviour.b = 'apply_throw';
    const p = engine.execute(req(['a', 'b']));
    await until(() => exits.length === 1);
    expect(exits).toEqual([[76, 'apply_throw']]);
    expect(sm.state).toBe('restoring');
    await ack(0, 11);
    const r = await p;
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ partial: true, ops: [{ state: 'acked' }, { state: 'failed' }] });
  });

  it('apply throw on op 2: the rebuild waits landed dequeues, then answers 202 pending if op 1 never acked', async () => {
    behaviour.b = 'apply_throw';
    const p = engine.execute(req(['a', 'b']));
    await until(() => exits.length === 1 && !applyPhaseLock.held); // the rebuild first waits for the apply-phase lock
    await engine.waitLandedDequeues(5); // the rebuild's bounded wait
    await engine.answerInFlight();
    const r = await p;
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({
      status: 'pending',
      ops: [{ state: 'queued' }, { state: 'failed' }],
    });
  });

  it('outbox write failure => 202 unknown, halt outbox_write_failed', async () => {
    behaviour.a = 'outbox_throw';
    const r = await engine.execute(req(['a', 'b']));
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({
      status: 'unknown',
      ops: [{ state: 'unknown' }, { state: 'skipped' }],
    });
    expect(halts).toEqual(['outbox_write_failed']);
    expect(exits).toEqual([]);
  });

  it('reordered => 200 reordered with requery, exit 75 scheduled, latch closed', async () => {
    const p = engine.execute(req(['a'], undefined, [true]));
    await until(() => rec()?.ops[0]?.state === 'queued');
    await ack(0, 13); // a peer mutation took 11
    const r = await p;
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      reordered: true,
      ops: [{ state: 'acked', result: null, requery: true }],
    });
    expect(exits).toEqual([[75, 'reordered']]);
    expect(latch).toHaveBeenCalled();
    expect(await writeLockHeld()).toBe(true); // held from the triggering request until exit
  });

  it('exit scheduled and answered, then a halt cancels the exit ⇒ the write lock is released; a same-key retry answers promptly', async () => {
    const p = engine.execute(req(['a'], undefined, [true]));
    await until(() => rec()?.ops[0]?.state === 'queued');
    await ack(0, 13); // reordered ⇒ exit 75 scheduled, lock kept
    expect((await p).status).toBe(200);
    expect(await writeLockHeld()).toBe(true);
    sm.halt('durable_write_failed'); // clears the scheduled exit: the process never ends on its own
    let answered = false;
    const retry = engine.execute(req(['a'], undefined, [true])).then((r) => {
      answered = true;
      return r;
    });
    await until(() => answered);
    expect((await retry).status).toBe(200);
  });

  it('timeout => 202 pending, ledger completed later by the observer', async () => {
    vi.useFakeTimers();
    const p = engine.execute(req(['a']));
    await vi.waitFor(() =>
      expect(rec()?.ops[0]?.state === 'queued' && !applyPhaseLock.held).toBe(true)
    ); // dequeue wait armed
    await vi.advanceTimersByTimeAsync(30_000);
    const r = await p;
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: 'pending', ops: [{ state: 'queued' }] });
    vi.useRealTimers();
    await ack(0, 11);
    expect(rec()!.ops[0]).toMatchObject({ state: 'acked', version: 11, result: 'res:a' });
  });

  it('same key twice concurrently => second waits on the lock and is answered from the record, one execution', async () => {
    const p1 = engine.execute(req(['a']));
    const p2 = engine.execute(req(['a']));
    await until(() => rec()?.ops[0]?.state === 'queued');
    await ack(0, 11);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(200);
    expect(r2).toEqual(r1);
    expect(specs).toHaveLength(1);
  });

  it('same key, different body => 422 key_reuse', async () => {
    const p = engine.execute(req(['a']));
    await until(() => rec()?.ops[0]?.state === 'queued');
    await ack(0, 11);
    await p;
    expect(await engine.execute({ ...req(['a']), body: { other: 1 } })).toEqual({
      status: 422,
      body: { error: 'key_reuse' },
    });
  });

  it('retry of a reordered record => 200 reordered, id null', async () => {
    const p = engine.execute(req(['a'], undefined, [true]));
    await until(() => rec()?.ops[0]?.state === 'queued');
    await ack(0, 12);
    await p;
    // exit 75 holds the write lock; the retry lands on the relaunched process
    sm = new StateMachine();
    sm.state = 'live';
    verdicts = new Verdicts({ ledger, sm, onReordered: () => {} });
    engine = build();
    const r = await engine.execute(req(['a'], undefined, [true]));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      reordered: true,
      results: [null],
      ops: [{ result: null, requery: true }],
    });
    expect(specs).toHaveLength(1);
  });

  it('client socket closed during the wait => op acked in ledger; retry => 200 stored result', async () => {
    vi.useFakeTimers();
    const p = engine.execute(req(['a']));
    await vi.waitFor(() =>
      expect(rec()?.ops[0]?.state === 'queued' && !applyPhaseLock.held).toBe(true)
    ); // dequeue wait armed
    await vi.advanceTimersByTimeAsync(30_000); // nobody reads this answer
    await p;
    vi.useRealTimers();
    await ack(0, 11);
    const r = await engine.execute(req(['a']));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ results: ['res:a'], ops: [{ state: 'acked', version: 11 }] });
    expect(specs).toHaveLength(1);
  });

  it('retry of a queued record waits for the dequeue without the write lock', async () => {
    vi.useFakeTimers();
    const p = engine.execute(req(['a']));
    await vi.waitFor(() =>
      expect(rec()?.ops[0]?.state === 'queued' && !applyPhaseLock.held).toBe(true)
    ); // dequeue wait armed
    await vi.advanceTimersByTimeAsync(30_000);
    await p;
    vi.useRealTimers();
    const retry = engine.execute(req(['a']));
    await new Promise((r) => setTimeout(r, 5));
    // the retry waits without the write lock: another key reaches the gate meanwhile
    diag.pendingCount = 1;
    expect(await engine.execute(req(['b'], 'key-0000000000000002'))).toEqual({
      status: 503,
      body: { error: 'pending' },
    });
    await ack(0, 11);
    expect((await retry).status).toBe(200);
  });

  it('intent ops are re-executed with the same opIds and a refreshed base', async () => {
    const p = engine.execute(req(['a', 'b']));
    await until(() => rec()?.ops[1]?.state === 'queued');
    await ack(0, 11);
    await ack(1, 12);
    await p;
    // simulate a crash after op 1 acked and before op 2 was enqueued
    const r0 = rec()!;
    r0.ops[1] = { opId: r0.ops[1]!.opId, state: 'intent' };
    await ledger.upsert(r0);
    specs = [];
    diag.cursor = 20;
    const retry = engine.execute(req(['a', 'b']));
    await until(() => rec()?.ops[1]?.state === 'queued');
    expect(specs.map((s) => s.idempotencyKey)).toEqual([r0.ops[1]!.opId]);
    expect(rec()!.base).toBe(20);
    await ack(1, 21); // base + 1 for the first op of this execution: in order
    const r = await retry;
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty('reordered');
  });

  it('record [acked, intent] retried => only op 2 executed, same opId, new base', async () => {
    const p = engine.execute(req(['a', 'b']));
    await until(() => rec()?.ops[1]?.state === 'queued');
    await ack(0, 11);
    await ack(1, 12);
    await p;
    const r0 = rec()!;
    r0.ops[1] = { opId: r0.ops[1]!.opId, state: 'intent' };
    await ledger.upsert(r0);
    specs = [];
    diag.cursor = 30;
    const retry = engine.execute(req(['a', 'b']));
    await until(() => rec()?.ops[1]?.state === 'queued');
    expect(specs).toHaveLength(1);
    expect(specs[0]!.op).toBe('b');
    expect(specs[0]!.idempotencyKey).toBe(r0.ops[1]!.opId);
    expect(rec()!.base).toBe(30);
    await ack(1, 31);
    expect((await retry).status).toBe(200);
  });

  it('record [failed, intent] retried => 200 partial, nothing executed', async () => {
    const r0 = {
      key: 'key-0000000000000001',
      bodyHash: bodyHash('POST', '/v1/x', { ops: ['a', 'b'] }),
      nonce: 'n',
      base: 1,
      reordered: false,
      partial: false,
      generated: {},
      ops: [
        { opId: 'o1', state: 'acked' as const, version: 2 },
        { opId: 'o2', state: 'failed' as const },
        { opId: 'o3', state: 'intent' as const },
      ],
    };
    await ledger.upsert(r0);
    const r = await engine.execute(req(['a', 'b']));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ partial: true });
    expect(specs).toHaveLength(0);
  });

  it('crash after intent (no outbox entry) => retry executes op 1 with the same opId', async () => {
    const r0 = {
      key: 'key-0000000000000001',
      bodyHash: bodyHash('POST', '/v1/x', { ops: ['a'] }),
      nonce: 'n',
      base: 1,
      reordered: false,
      partial: false,
      generated: {},
      ops: [{ opId: 'hdl_x', state: 'intent' as const }],
    };
    await ledger.upsert(r0);
    const retry = engine.execute(req(['a']));
    await until(() => rec()?.ops[0]?.state === 'queued');
    expect(specs.map((s) => s.idempotencyKey)).toEqual(['hdl_x']);
    await ack(0, 11);
    expect((await retry).status).toBe(200);
  });

  it('reordered record with an intent op is not re-executed: 200 reordered, intent op skipped', async () => {
    const r0 = {
      key: 'key-0000000000000001',
      bodyHash: bodyHash('POST', '/v1/x', { ops: ['a', 'b'] }),
      nonce: 'n',
      base: 1,
      reordered: true,
      partial: false,
      generated: {},
      ops: [
        { opId: 'o1', state: 'acked' as const, version: 5, create: true },
        { opId: 'o2', state: 'intent' as const },
      ],
    };
    await ledger.upsert(r0);
    const r = await engine.execute(req(['a', 'b'], undefined, [true]));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      reordered: true,
      partial: true,
      results: [null],
      ops: [{ requery: true }, { state: 'skipped' }],
    });
    expect(specs).toHaveLength(0);
    expect(rec()!.ops[1]!.state).toBe('skipped');
  });

  it('retrying the skipped reordered record again answers identically with no further ledger write', async () => {
    const r0 = {
      key: 'key-0000000000000001',
      bodyHash: bodyHash('POST', '/v1/x', { ops: ['a', 'b'] }),
      nonce: 'n',
      base: 1,
      reordered: true,
      partial: false,
      generated: {},
      ops: [
        { opId: 'o1', state: 'acked' as const, version: 5 },
        { opId: 'o2', state: 'intent' as const },
      ],
    };
    await ledger.upsert(r0);
    const first = await engine.execute(req(['a', 'b']));
    expect(first.body).toMatchObject({
      reordered: true,
      partial: true,
      ops: [{ state: 'acked' }, { state: 'skipped' }],
    });
    const spy = vi.spyOn(ledger, 'upsert');
    const second = await engine.execute(req(['a', 'b']));
    expect(second).toEqual(first);
    expect(spy).not.toHaveBeenCalled();
  });

  it('reordered [acked, queued, intent]: intent skipped, then waits on the queued op', async () => {
    const r0 = {
      key: 'key-0000000000000001',
      bodyHash: bodyHash('POST', '/v1/x', { ops: ['a', 'b', 'c'] }),
      nonce: 'n',
      base: 1,
      reordered: true,
      partial: false,
      generated: {},
      ops: [
        { opId: 'o1', state: 'acked' as const, version: 5 },
        { opId: 'o2', state: 'queued' as const },
        { opId: 'o3', state: 'intent' as const },
      ],
    };
    await ledger.upsert(r0);
    let done = false;
    const p = engine.execute(req(['a', 'b', 'c'])).then((r) => {
      done = true;
      return r;
    });
    await until(() => rec()?.ops[2]?.state === 'skipped');
    await new Promise((r) => setTimeout(r, 5));
    expect(done).toBe(false);
    expect(specs).toHaveLength(0);
    verdicts.onMutationAck('o2', 6);
    await verdicts.onDequeued('o2', 'ack');
    const r = await p;
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      reordered: true,
      partial: true,
      ops: [{ state: 'acked' }, { state: 'acked' }, { state: 'skipped' }],
    });
  });

  it('a retry of a reordered record with a queued op is answered by answerInFlight: 202 pending, never 200', async () => {
    const r0 = {
      key: 'key-0000000000000001',
      bodyHash: bodyHash('POST', '/v1/x', { ops: ['a', 'b'] }),
      nonce: 'n',
      base: 1,
      reordered: true,
      partial: false,
      generated: {},
      ops: [
        { opId: 'o1', state: 'acked' as const, version: 5 },
        { opId: 'o2', state: 'queued' as const },
      ],
    };
    await ledger.upsert(r0);
    let done = false;
    const retry = engine.execute(req(['a', 'b'])).then((r) => {
      done = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(done).toBe(false); // the queued op is waited on, not answered 200 at once
    sm.set('restoring', 'blob_newer');
    sm.scheduleExit(77, 'blob_newer');
    await engine.answerInFlight();
    expect(await retry).toMatchObject({
      status: 202,
      body: { status: 'pending', reordered: true, ops: [{ state: 'acked' }, { state: 'queued' }] },
    });
  });

  it('outbox_blocked: a record with queued ops answers 202 blocked', async () => {
    vi.useFakeTimers();
    const p = engine.execute(req(['a']));
    await vi.waitFor(() =>
      expect(rec()?.ops[0]?.state === 'queued' && !applyPhaseLock.held).toBe(true)
    ); // dequeue wait armed
    await vi.advanceTimersByTimeAsync(30_000);
    await p;
    vi.useRealTimers();
    sm.state = 'outbox_blocked';
    const r = await engine.execute(req(['a']));
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: 'blocked' });
  });

  it('a retry waiting on queued ops is answered by answerInFlight: 202 pending with per-op states', async () => {
    vi.useFakeTimers();
    const p = engine.execute(req(['a']));
    await vi.waitFor(() =>
      expect(rec()?.ops[0]?.state === 'queued' && !applyPhaseLock.held).toBe(true)
    ); // dequeue wait armed
    await vi.advanceTimersByTimeAsync(30_000);
    await p;
    vi.useRealTimers();
    const retry = engine.execute(req(['a']));
    await new Promise((r) => setTimeout(r, 5));
    sm.set('restoring', 'blob_newer');
    sm.scheduleExit(77, 'blob_newer');
    await engine.answerInFlight();
    expect(await retry).toMatchObject({
      status: 202,
      body: { status: 'pending', ops: [{ state: 'queued' }] },
    });
  });

  it('answerInFlight during a 77 => 202 pending with per-op states', async () => {
    const p = engine.execute(req(['a', 'b']));
    await until(() => rec()?.ops[1]?.state === 'queued');
    await ack(0, 11);
    sm.set('restoring', 'blob_newer');
    sm.scheduleExit(77, 'blob_newer');
    await engine.answerInFlight();
    const r = await p;
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({
      status: 'pending',
      ops: [{ state: 'acked', version: 11 }, { state: 'queued' }],
    });
  });
});

describe('WriteEngine logging', () => {
  it('an Idempotency-Key never appears in the log, only its sha256 reference', async () => {
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => {
      out.push(s);
      return true;
    }) as never);
    const k1 = 'RECOGNISABLE-key-one-0001';
    const k2 = 'RECOGNISABLE-key-two-0002';
    behaviour = { b: 'prepare_throw' };
    failUpsert(2); // the failure write after op b throws
    await engine.execute(req(['b'], k2));
    const p = engine.execute(req(['a'], k1, [true]));
    await until(() => rec(k1)?.ops[0]?.state === 'queued');
    await ack(0, 13, k1); // reordered: logs a warning about the record
    await p;
    vi.restoreAllMocks();
    const all = out.join('');
    expect(all).toContain('write op threw');
    expect(all).toContain('write reordered');
    expect(all).not.toContain('RECOGNISABLE');
    expect(all).toContain(keyRef(k1));
    expect(keyRef(k1)).toMatch(/^[0-9a-f]{12}$/);
  });

  it('a throwing op logs its error name and code, never its message', async () => {
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => {
      out.push(s);
      return true;
    }) as never);
    const err = Object.assign(new TypeError('payee "Mario Rossi" not found'), { code: 'E_PAYEE' });
    const r = await new WriteEngine({
      ...deps(),
      run: async () => {
        throw err;
      },
    }).execute(req(['a']));
    vi.restoreAllMocks();
    expect(r.status).toBe(422);
    const line = JSON.parse(out.find((l) => l.includes('write op threw'))!);
    expect(line.err).toEqual({ name: 'TypeError', code: 'E_PAYEE' });
    expect(out.join('')).not.toContain('Mario Rossi');
  });
});
