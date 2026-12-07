import { describe, expect, it, vi } from 'vitest';
import { json, type Result } from '../src/api/result.js';
import type { WriteRequest } from '../src/writes/engine.js';
import { drainPushQueue, type PushItem } from '../src/writes/push-drain.js';
import { log } from '../src/logging.js';

vi.mock('../src/logging.js', () => ({ log: vi.fn() }));

const ADD = {
  op: 'transactions.add',
  args: { budgetId: 4, accountId: 1, date: '2026-11-27', outflow: 90000, payee: 'Dr' },
};

function setup(
  items: PushItem[],
  payloads: Record<string, unknown>,
  answers: number[] = [],
  applied = new Set<string>(),
  recorded = new Set<string>()
) {
  const acks: [string, string][] = [];
  const reqs: WriteRequest[] = [];
  const deps = {
    queue: async () => items,
    ack: async (id: string, s: 'processed' | 'failed') => {
      acks.push([id, s]);
    },
    decrypt: async (p: string) => {
      const v = payloads[p];
      if (v === undefined) throw new Error('bad key');
      return v as { op: string; args: Record<string, unknown> };
    },
    services: () => undefined,
    applied: (id: string) => applied.has(id),
    recorded: (k: string) => recorded.has(k),
    execute: vi.fn(async (r: WriteRequest): Promise<Result> => {
      reqs.push(r);
      return json(answers.shift() ?? 200, {});
    }),
    budgetIds: () => [4, 5], // both budgets of the space
  };
  return { deps, acks, reqs };
}

describe('drainPushQueue', () => {
  it('drained item uses mutation id pushq_<item id>', async () => {
    // the browser drains under the same id, so the server's UNIQUE(space_id, id) keeps one copy
    const { deps, reqs } = setup([{ id: 'x7', encrypted_payload: 'p' }], {
      p: { op: 'transactions.deleteByRef', args: { messageId: 'm1' } },
    });
    await drainPushQueue(deps);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]!.key).toBe('pushq_x7');
    expect(reqs[0]!.opIds).toEqual(['pushq_x7']);
  });

  it('runs an add under the web app id pushq_<item> with the push identity, then acks it processed', async () => {
    const { deps, acks, reqs } = setup([{ id: 'q1', message_id: 'm1', encrypted_payload: 'p1' }], {
      p1: ADD,
    });
    expect(await drainPushQueue(deps)).toEqual({ processed: 1, failed: 0, left: 0 });
    expect(reqs[0]!.key).toBe('pushq_q1');
    expect(reqs[0]!.opIds).toEqual(['pushq_q1']);
    expect(reqs[0]!.ops[0]!.op).toBe('transactions.add');
    expect(reqs[0]!.ops[0]!.create).toBe(true);
    expect(
      (reqs[0]!.ops[0]!.args.importIdentities as { operationId: string }[])[0]!.operationId
    ).toBe('push:m1');
    expect(acks).toEqual([['q1', 'processed']]);
  });

  it('drains an item for any budget of the space, not only the default one', async () => {
    const { deps, acks, reqs } = setup([{ id: 's2', encrypted_payload: 'second' }], {
      second: { ...ADD, args: { ...ADD.args, budgetId: 5 } },
    });
    expect(await drainPushQueue(deps)).toEqual({ processed: 1, failed: 0, left: 0 });
    expect(reqs[0]!.ops[0]!.args.budgetId).toBe(5);
    expect(acks).toEqual([['s2', 'processed']]);
  });

  it('leaves for the web app what it cannot judge: undecryptable, other budget, op the Push API does not send', async () => {
    const { deps, acks, reqs } = setup(
      [
        { id: 'a', encrypted_payload: 'nokey' },
        { id: 'b', encrypted_payload: 'other' },
        { id: 'c', encrypted_payload: 'odd' },
      ],
      {
        other: { ...ADD, args: { ...ADD.args, budgetId: 9 } },
        odd: { op: 'budgets.delete', args: { budgetId: 4 } },
      }
    );
    expect(await drainPushQueue(deps)).toEqual({ processed: 0, failed: 0, left: 3 });
    expect(reqs).toEqual([]);
    expect(acks).toEqual([]);
  });

  it('acks failed only on an admin drop (409); leaves a refusal (422) and a 202 pending, stops at a closed gate (503)', async () => {
    const items = ['r', 'd', 'p', 'g', 'z'].map((id) => ({ id, encrypted_payload: 'p' }));
    const { deps, acks, reqs } = setup(items, { p: ADD }, [422, 409, 202, 503]);
    expect(await drainPushQueue(deps)).toEqual({ processed: 0, failed: 1, left: 3 });
    expect(reqs.map((r) => r.key)).toEqual(['pushq_r', 'pushq_d', 'pushq_p', 'pushq_g']);
    expect(acks).toEqual([['d', 'failed']]);
  });

  it('a refused item (422) stays pending, retried every pass, logged once per item id', async () => {
    vi.mocked(log).mockClear();
    const refused = new Set<string>();
    const items = ['r1', 'r2'].map((id) => ({ id, encrypted_payload: 'p' }));
    const { deps, acks, reqs } = setup(items, { p: ADD }, [422, 422, 422, 422, 200, 422]);
    const pass = () => drainPushQueue({ ...deps, refused });
    expect(await pass()).toEqual({ processed: 0, failed: 0, left: 2 });
    expect(await pass()).toEqual({ processed: 0, failed: 0, left: 2 });
    expect(await pass()).toEqual({ processed: 1, failed: 0, left: 1 }); // r1 went through later
    expect(reqs).toHaveLength(6);
    expect(acks).toEqual([['r1', 'processed']]);
    const refusedLogs = vi
      .mocked(log)
      .mock.calls.filter((c) => (c[2] as { why?: string } | undefined)?.why === 'refused');
    expect(refusedLogs.map((c) => (c[2] as { item: string }).item)).toEqual(['r1', 'r2']);
  });

  it('acks without executing an item the local DB already applied (web app drained it, its ack was lost)', async () => {
    const { deps, acks, reqs } = setup(
      [{ id: 'q1', encrypted_payload: 'p' }],
      { p: ADD },
      [],
      new Set(['pushq_q1'])
    );
    expect(await drainPushQueue(deps)).toEqual({ processed: 1, failed: 0, left: 0 });
    expect(reqs).toEqual([]);
    expect(acks).toEqual([['q1', 'processed']]);
  });

  it('asks the ledger, not the local DB, about an item it executed itself (its op may still be in the outbox)', async () => {
    const ids = new Set(['pushq_q1']);
    const { deps, acks, reqs } = setup(
      [{ id: 'q1', encrypted_payload: 'p' }],
      { p: ADD },
      [202],
      ids,
      ids
    );
    expect(await drainPushQueue(deps)).toEqual({ processed: 0, failed: 0, left: 1 });
    expect(reqs.map((r) => r.key)).toEqual(['pushq_q1']);
    expect(acks).toEqual([]);
  });

  it('drains a by-ref op, which carries no budgetId', async () => {
    const { deps, acks } = setup([{ id: 'u', encrypted_payload: 'p' }], {
      p: { op: 'transactions.deleteByRef', args: { messageId: 'm1' } },
    });
    expect(await drainPushQueue(deps)).toEqual({ processed: 1, failed: 0, left: 0 });
    expect(acks).toEqual([['u', 'processed']]);
  });

  it('marks split lines as pushed and drops a malformed time', async () => {
    const split = {
      op: 'transactions.add',
      args: { ...ADD.args, time: '25:99', splits: [{ categoryId: 1, outflow: 1, mirror: 5 }] },
    };
    const { deps, reqs } = setup([{ id: 's', encrypted_payload: 'p' }], { p: split });
    await drainPushQueue(deps);
    const a = reqs[0]!.ops[0]!.args;
    expect(a.time).toBeUndefined();
    expect(a.fromPush).toBe(true);
    expect((a.splits as Record<string, unknown>[])[0]!.mirror).toBeUndefined();
  });
});
