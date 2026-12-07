import { describe, expect, it } from 'vitest';
import type { LedgerOp, LedgerRecord, OpState } from '../src/platform/ledger.js';
import { decide } from '../src/writes/ledger-rules.js';

const rec = (
  states: OpState[],
  extra: Partial<LedgerRecord> = {},
  ops: Partial<LedgerOp>[] = []
): LedgerRecord => ({
  key: 'k',
  bodyHash: 'h',
  nonce: 'n',
  base: 0,
  reordered: false,
  partial: false,
  generated: {},
  ops: states.map((state, i) => ({ opId: `op${i + 1}`, state, ...ops[i] })),
  ...extra,
});
const ans = (d: ReturnType<typeof decide>) => {
  if (d.kind !== 'answer') throw new Error(`expected answer, got ${d.kind}`);
  return d;
};

describe('decide', () => {
  it('no record => proceed', () => expect(decide(undefined, 'h')).toEqual({ kind: 'proceed' }));
  it('different hash => key_reuse', () =>
    expect(decide(rec(['acked']), 'x')).toEqual({ kind: 'key_reuse' }));
  it('dropped => 409 with per-op states', () => {
    const d = ans(decide(rec(['acked', 'dropped']), 'h'));
    expect(d.status).toBe(409);
    expect(d.body.ops.map((o) => o.state)).toEqual(['acked', 'dropped']);
  });
  it('unknown => 202 unknown', () => {
    const d = ans(decide(rec(['unknown']), 'h'));
    expect([d.status, d.body.status]).toEqual([202, 'unknown']);
  });
  it('nacked => 202 blocked', () => {
    const d = ans(decide(rec(['nacked', 'queued']), 'h'));
    expect([d.status, d.body.status]).toEqual([202, 'blocked']);
  });
  it('op 1 failed => 422', () => {
    expect(ans(decide(rec(['failed', 'skipped']), 'h')).status).toBe(422);
  });
  it('all acked => 200 with stored results and flags', () => {
    const d = ans(
      decide(
        rec(['acked', 'acked'], { reordered: true, partial: true }, [
          { result: { a: 1 }, version: 3 },
          { result: 2 },
        ]),
        'h'
      )
    );
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ reordered: true, partial: true, results: [{ a: 1 }, 2] });
    expect(d.body.ops[0]).toMatchObject({ id: 'op1', version: 3 });
  });
  it('drained op => result null', () => {
    const d = ans(
      decide(rec(['acked'], {}, [{ drained: true, result: 'x', entry: { id: 'e' } as never }]), 'h')
    );
    expect(d.body.ops[0].result).toBeNull();
    expect(d.body.ops[0].entry).toEqual({ id: 'e' });
    expect(d.body.ops[0].requery).toBeUndefined();
  });
  it('creates of a reordered record => requery', () => {
    const d = ans(
      decide(
        rec(['acked', 'acked'], { reordered: true }, [
          { create: true, result: 'x' },
          { result: 'y' },
        ]),
        'h'
      )
    );
    expect(d.body.ops[0]).toMatchObject({ result: null, requery: true });
    expect(d.body.ops[1].requery).toBeUndefined();
  });
  it('failed after acked => 200 partial', () => {
    const d = ans(decide(rec(['acked', 'failed', 'skipped']), 'h'));
    expect([d.status, d.body.partial]).toEqual([200, true]);
  });
  it('queued => wait', () => {
    expect(decide(rec(['acked', 'queued', 'queued']), 'h')).toEqual({
      kind: 'wait',
      opIds: ['op2', 'op3'],
    });
  });
  it('intent with all others acked => reexecute from first intent', () => {
    expect(decide(rec(['acked', 'intent', 'intent']), 'h')).toEqual({
      kind: 'reexecute',
      fromIndex: 1,
    });
  });
  it('queued op before failed/skipped => wait, never 200', () => {
    expect(decide(rec(['acked', 'queued', 'failed', 'skipped']), 'h')).toEqual({
      kind: 'wait',
      opIds: ['op2'],
    });
  });
  it('record with no ops => 422 failed', () => {
    expect(ans(decide(rec([]), 'h')).status).toBe(422);
  });
  it('dropped and unknown together => 409 (dropped first)', () => {
    expect(ans(decide(rec(['unknown', 'dropped']), 'h')).status).toBe(409);
  });
  it('intent next to failed => 200 partial, never reexecute', () => {
    const d = ans(decide(rec(['acked', 'failed', 'intent']), 'h'));
    expect([d.status, d.body.partial]).toEqual([200, true]);
  });
});
