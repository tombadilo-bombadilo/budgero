import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MutationPayload } from '@budgero/runtime';
import { Ledger, type LedgerOp, type LedgerRecord } from '../src/platform/ledger.js';
import { StateMachine } from '../src/state.js';
import { Verdicts } from '../src/writes/verdict.js';
import { OutboxStorage } from '../src/platform/queue-storage.js';

let dir: string;
let ledger: Ledger;
let sm: StateMachine;
let onReordered: ReturnType<typeof vi.fn<(key: string) => void>>;
let v: Verdicts;

const m = (id: string): MutationPayload => ({
  id,
  baseVersion: 1,
  v: 2,
  op: 'noop',
  args: {},
  timestamp: new Date('2026-11-01T00:00:00Z'),
  spaceId: 's1',
});
const rec = (
  key: string,
  ops: (Partial<LedgerOp> & { opId: string })[],
  base = 10
): LedgerRecord => ({
  key,
  bodyHash: 'h',
  nonce: 'n',
  base,
  reordered: false,
  partial: false,
  generated: {},
  ops: ops.map((o) => ({ state: 'queued', entry: m(o.opId), ...o })),
});
const persisted = async (key: string) =>
  (
    JSON.parse(await readFile(join(dir, 'ledger.json'), 'utf8')) as { records: LedgerRecord[] }
  ).records.find((r) => r.key === key)!;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bh-verdict-'));
  ledger = new Ledger(dir, () => false);
  sm = new StateMachine();
  sm.state = 'live';
  onReordered = vi.fn<(key: string) => void>();
  v = new Verdicts({ ledger, sm, onReordered });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('Verdicts', () => {
  it('onEnqueued => ledger op queued with entry', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a', state: 'intent', entry: undefined }]));
    await v.onEnqueued(m('a'));
    expect((await persisted('k')).ops[0]).toMatchObject({ state: 'queued', entry: { id: 'a' } });
  });

  it('ack versions base+1, base+2 in order => both acked, no verdict', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a' }, { opId: 'b' }]));
    v.expect('k', 10, ['a', 'b']);
    v.onMutationAck('a', 11);
    await v.onDequeued('a', 'ack');
    v.onMutationAck('b', 12);
    await v.onDequeued('b', 'ack');
    const r = await persisted('k');
    expect(r.reordered).toBe(false);
    expect(r.ops.map((o) => [o.state, o.version])).toEqual([
      ['acked', 11],
      ['acked', 12],
    ]);
    expect(onReordered).not.toHaveBeenCalled();
    expect(sm.state).toBe('live');
  });

  it('version gap => reordered persisted, create result null+requery, onReordered called once', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a', create: true, result: { id: 5 } }]));
    v.expect('k', 10, ['a']);
    v.onMutationAck('a', 12);
    const p = v.onDequeued('a', 'ack');
    // synchronous: in-memory record, callback and state before the ledger write resolves
    expect(ledger.byKey('k')!.reordered).toBe(true);
    expect(onReordered).toHaveBeenCalledWith('k');
    expect(sm.state).toBe('restoring');
    await p;
    const r = await persisted('k');
    expect(r.reordered).toBe(true);
    expect(r.ops[0]).toMatchObject({ state: 'acked', version: 12, result: null, requery: true });
    expect(onReordered).toHaveBeenCalledTimes(1);
  });

  it('a later op of an already reordered record does not call onReordered again', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a' }, { opId: 'b' }]));
    v.expect('k', 10, ['a', 'b']);
    v.onMutationAck('a', 12);
    await v.onDequeued('a', 'ack');
    v.onMutationAck('b', 14);
    await v.onDequeued('b', 'ack');
    expect(onReordered).toHaveBeenCalledTimes(1);
    expect((await persisted('k')).ops.map((o) => o.state)).toEqual(['acked', 'acked']);
  });

  it('version 0 => reordered', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a' }]));
    v.expect('k', 10, ['a']);
    v.onMutationAck('a', 0);
    await v.onDequeued('a', 'ack');
    expect((await persisted('k')).reordered).toBe(true);
    expect(onReordered).toHaveBeenCalledWith('k');
  });

  it('dequeue with no recorded version => reordered', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a' }]));
    v.expect('k', 10, ['a']);
    await v.onDequeued('a', 'ack');
    const r = await persisted('k');
    expect(r.reordered).toBe(true);
    expect(r.ops[0].state).toBe('acked');
    expect(r.ops[0].version).toBeUndefined();
  });

  it('drained op dequeued => acked with result null and entry kept, no verdict', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a', drained: true, result: 'x' }]));
    await v.onDequeued('a', 'ack'); // implicit ack, no expectation: still no verdict
    const r = await persisted('k');
    expect(r.reordered).toBe(false);
    expect(r.ops[0]).toMatchObject({ state: 'acked', result: null, entry: { id: 'a' } });
    expect(onReordered).not.toHaveBeenCalled();
  });

  it("202'd op acked later at base+2 instead of base+1 => reordered", async () => {
    await ledger.upsert(rec('k', [{ opId: 'a' }]));
    v.expect('k', 10, ['a']);
    expect(await v.waitDequeued(['a'], 10)).toBe('timeout'); // the request answered 202
    v.onMutationAck('a', 12); // after a reconnect
    await v.onDequeued('a', 'ack');
    expect((await persisted('k')).reordered).toBe(true);
    expect(onReordered).toHaveBeenCalledWith('k');
  });

  it('op re-executed from index 1: positions count among the expected ops only', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a', state: 'acked', version: 11 }, { opId: 'b' }]));
    v.expect('k', 20, ['b']);
    v.onMutationAck('b', 21);
    await v.onDequeued('b', 'ack');
    expect((await persisted('k')).reordered).toBe(false);
  });

  it('drop dequeue and dequeue of an already terminal op leave the ledger alone', async () => {
    await ledger.upsert(
      rec('k', [
        { opId: 'a', state: 'dropped' },
        { opId: 'b', state: 'acked', version: 3 },
      ])
    );
    await v.onDequeued('a', 'drop');
    await v.onDequeued('b', 'ack');
    expect((await persisted('k')).ops.map((o) => [o.state, o.version])).toEqual([
      ['dropped', undefined],
      ['acked', 3],
    ]);
    expect(onReordered).not.toHaveBeenCalled();
  });

  it('a failed ledger write is persisted by the retry save before the outbox rename', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a', create: true, result: { id: 5 } }]));
    const box = new OutboxStorage(dir, {
      onEnqueued: (e) => v.onEnqueued(e),
      onDequeued: (id, c) => v.onDequeued(id, c),
      onClear() {},
    });
    await box.save('s1', [m('a')]);
    v.expect('k', 10, ['a']);
    v.onMutationAck('a', 12);
    vi.spyOn(ledger.chain, 'write').mockRejectedValueOnce(new Error('disk full'));
    await expect(box.save('s1', [])).rejects.toMatchObject({
      name: 'OutboxWriteError',
      cause: { message: 'disk full' },
    });
    expect((await persisted('k')).ops[0].state).toBe('queued');
    await box.save('s1', []);
    const r = await persisted('k');
    expect(r.reordered).toBe(true);
    expect(r.ops[0]).toMatchObject({ state: 'acked', version: 12, result: null, requery: true });
  });

  it('a duplicate ack of an already dequeued op is not recorded', async () => {
    await ledger.upsert(rec('k', [{ opId: 'a', state: 'acked', version: 11 }]));
    v.onMutationAck('a', 11);
    expect((v as unknown as { versions: Map<string, number> }).versions.size).toBe(0);
  });

  it('waitDequeued does not count an unknown op as dequeued', async () => {
    expect(await v.waitDequeued(['nope'], 10)).toBe('timeout');
  });

  it("waitDequeued resolves 'all' once every op dequeued", async () => {
    await ledger.upsert(rec('k', [{ opId: 'a' }, { opId: 'b' }]));
    v.expect('k', 10, ['a', 'b']);
    const w = v.waitDequeued(['a', 'b'], 5_000);
    v.onMutationAck('a', 11);
    await v.onDequeued('a', 'ack');
    v.onMutationAck('b', 12);
    await v.onDequeued('b', 'ack');
    expect(await w).toBe('all');
  });

  it("waitDequeued resolves 'reordered' as soon as the verdict lands", async () => {
    await ledger.upsert(rec('k', [{ opId: 'a' }, { opId: 'b' }]));
    v.expect('k', 10, ['a', 'b']);
    const w = v.waitDequeued(['a', 'b'], 5_000);
    v.onMutationAck('a', 13);
    await v.onDequeued('a', 'ack'); // b still queued behind the latch
    expect(await w).toBe('reordered');
    expect(await v.waitDequeued(['a', 'b'], 5_000)).toBe('reordered'); // already reordered
  });

  it('waitDequeued(stopOnReordered=false) keeps waiting on the queued ops of a reordered record', async () => {
    await ledger.upsert({
      ...rec('k', [{ opId: 'a', state: 'acked', version: 13 }, { opId: 'b' }]),
      reordered: true,
    });
    expect(await v.waitDequeued(['b'], 20, false)).toBe('timeout');
    const w = v.waitDequeued(['b'], 5_000, false);
    v.onMutationAck('b', 14);
    await v.onDequeued('b', 'ack');
    expect(await w).toBe('all');
  });
});
