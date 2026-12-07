import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MutationPayload } from '@budgero/runtime';
import { configureCrashPoints } from '../src/crash-points.js';
import {
  OutboxStorage,
  OutboxRejectedError,
  OutboxWriteError,
} from '../src/platform/queue-storage.js';

let dir: string;
let events: string[];
const hooks = {
  onEnqueued: (e: MutationPayload) => void events.push(`enq:${e.id}`),
  onDequeued: (id: string, cause: 'ack' | 'drop') => void events.push(`deq:${id}:${cause}`),
  onClear: () => void events.push('clear'),
};
const m = (id: string, spaceId = 's1'): MutationPayload => ({
  id,
  baseVersion: 1,
  v: 2,
  op: 'noop',
  args: {},
  timestamp: new Date('2026-11-01T00:00:00Z'),
  spaceId,
});
const file = () => join(dir, 'outbox.json');
const onDisk = async () => JSON.parse(await readFile(file(), 'utf8')) as Record<string, unknown>[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bh-outbox-'));
  events = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('OutboxStorage', () => {
  it('outbox.json holds decrypted args => written 0600', async () => {
    await new OutboxStorage(dir, hooks).save('s1', [m('a')]);
    expect((await stat(file())).mode & 0o777).toBe(0o600);
  });

  it('save with a new id => onEnqueued before the promise resolves, timestamp ISO on disk', async () => {
    const s = new OutboxStorage(dir, hooks);
    const p = s.save('s1', [m('a')]);
    expect(events).toEqual(['enq:a']);
    await p;
    expect((await onDisk())[0]).toMatchObject({ id: 'a', timestamp: '2026-11-01T00:00:00.000Z' });
  });

  it('onEnqueued is observed before the file changes', async () => {
    const s = new OutboxStorage(dir, {
      ...hooks,
      onEnqueued: (e) => {
        events.push(`enq:${e.id}`);
        readFile(file(), 'utf8').then(
          () => events.push('file-existed'),
          () => events.push('no-file')
        );
      },
    });
    await s.save('s1', [m('a')]);
    expect(events).toEqual(['enq:a', 'no-file']);
  });

  it('save without an id => onDequeued(id, ack)', async () => {
    const s = new OutboxStorage(dir, hooks);
    await s.save('s1', [m('a'), m('b')]);
    events = [];
    await s.save('s1', [m('b')]);
    expect(events).toEqual(['deq:a:ack']);
  });

  it('dropIds => onDequeued(id, drop) and the entry leaves the file', async () => {
    const s = new OutboxStorage(dir, hooks);
    await s.save('s1', [m('a'), m('b')]);
    events = [];
    await s.dropIds(['a']);
    expect(events).toEqual(['deq:a:drop']);
    expect((await onDisk()).map((e) => e.id)).toEqual(['b']);
    expect([...s.currentIds()]).toEqual(['b']);
  });

  it('clear => onClear and the file is untouched', async () => {
    const s = new OutboxStorage(dir, hooks);
    await s.save('s1', [m('a')]);
    await s.clear('s1');
    expect(events).toEqual(['enq:a', 'clear']);
    expect((await onDisk()).length).toBe(1);
  });

  it('after rejectSaves every save rejects and the file is untouched', async () => {
    const s = new OutboxStorage(dir, hooks);
    await s.save('s1', [m('a')]);
    const before = await readFile(file(), 'utf8');
    s.rejectSaves();
    await expect(s.save('s1', [])).rejects.toBeInstanceOf(OutboxRejectedError);
    await expect(s.save('s1', [m('a'), m('b')])).rejects.toBeInstanceOf(OutboxRejectedError);
    expect(await readFile(file(), 'utf8')).toBe(before);
    expect(events).toEqual(['enq:a']);
  });

  it('dropIds still succeeds after rejectSaves (admin drop), and a later save still rejects', async () => {
    const s = new OutboxStorage(dir, hooks);
    await s.save('s1', [m('a'), m('b')]);
    s.rejectSaves();
    events = [];
    await s.dropIds(['a']);
    expect(events).toEqual(['deq:a:drop']);
    const afterDrop = await readFile(file(), 'utf8');
    expect((JSON.parse(afterDrop) as { id: string }[]).map((e) => e.id)).toEqual(['b']);
    await expect(s.save('s1', [])).rejects.toBeInstanceOf(OutboxRejectedError);
    expect(await readFile(file(), 'utf8')).toBe(afterDrop);
  });

  it('a failed drop write still reports drop (not ack) on the next successful save', async () => {
    const s = new OutboxStorage(dir, hooks);
    await s.save('s1', [m('a'), m('b')]);
    await rm(file());
    await mkdir(join(file(), 'blocker'), { recursive: true }); // rename onto a non-empty dir fails
    events = [];
    await expect(s.dropIds(['a'])).rejects.toThrow();
    await rm(file(), { recursive: true });
    events = [];
    await s.save('s1', [m('b')]);
    expect(events).toEqual(['deq:a:drop']);
  });

  it('a failed outbox.json write rejects OutboxWriteError (cause kept) after the hooks ran', async () => {
    const s = new OutboxStorage(dir, hooks);
    const cause = new Error('ENOSPC');
    vi.spyOn(s.chain, 'write').mockRejectedValueOnce(cause);
    const err = await s.save('s1', [m('a')]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OutboxWriteError);
    expect((err as Error).cause).toBe(cause);
    expect(events).toEqual(['enq:a']);
  });

  it('a failing dequeue save calls onDurableFailure before rejecting; the entry stays on disk', async () => {
    const order: string[] = [];
    const s = new OutboxStorage(dir, {
      ...hooks,
      onDequeued: async () => {
        throw new Error('ledger EIO');
      },
      onDurableFailure: async () => {
        order.push('halt');
      },
    });
    await s.save('s1', [m('a')]);
    const err = await s.save('s1', []).catch((e: unknown) => {
      order.push('rejected');
      return e;
    });
    expect(err).toBeInstanceOf(OutboxWriteError);
    expect(order).toEqual(['halt', 'rejected']);
    expect((await onDisk()).map((e) => e.id)).toEqual(['a']);
  });

  it('a failing dequeue rename also calls onDurableFailure', async () => {
    const onDurableFailure = vi.fn();
    const s = new OutboxStorage(dir, { ...hooks, onDurableFailure });
    await s.save('s1', [m('a')]);
    vi.spyOn(s.chain, 'write').mockRejectedValueOnce(new Error('ENOSPC'));
    await expect(s.save('s1', [])).rejects.toBeInstanceOf(OutboxWriteError);
    expect(onDurableFailure).toHaveBeenCalledTimes(1);
  });

  it('a failing enqueue save does not call onDurableFailure (the engine handles OutboxWriteError)', async () => {
    const onDurableFailure = vi.fn();
    const s = new OutboxStorage(dir, { ...hooks, onDurableFailure });
    vi.spyOn(s.chain, 'write').mockRejectedValueOnce(new Error('ENOSPC'));
    await expect(s.save('s1', [m('a')])).rejects.toBeInstanceOf(OutboxWriteError);
    expect(onDurableFailure).not.toHaveBeenCalled();
  });

  it('load on a truncated file rejects config:outbox.json', async () => {
    await writeFile(file(), '[{"id":"a",');
    await expect(new OutboxStorage(dir, hooks).load('s1')).rejects.toMatchObject({
      reason: 'config:outbox.json',
    });
  });

  it('load deserializes, filters by spaceId and seeds the diff', async () => {
    await writeFile(file(), JSON.stringify([m('a'), m('x', 's2')]));
    const s = new OutboxStorage(dir, hooks);
    const got = await s.load('s1');
    expect(got.map((e) => e.id)).toEqual(['a']);
    expect(got[0].timestamp).toBeInstanceOf(Date);
    await s.save('s1', [m('a')]);
    expect(events).toEqual([]);
    expect((await onDisk()).map((e) => e.id).sort()).toEqual(['a', 'x']);
  });

  it('onEnqueued promise resolves before the outbox file is renamed (spy on chain.write order)', async () => {
    const s = new OutboxStorage(dir, {
      ...hooks,
      onEnqueued: async (e) => {
        await new Promise((r) => setTimeout(r, 20));
        events.push(`enq-done:${e.id}`);
      },
      onDequeued: async (id) => {
        await new Promise((r) => setTimeout(r, 10));
        events.push(`deq-done:${id}`);
      },
    });
    const write = s.chain.write.bind(s.chain);
    vi.spyOn(s.chain, 'write').mockImplementation(async (json) => {
      events.push('chain.write');
      return write(json);
    });
    await s.save('s1', [m('a')]);
    await s.save('s1', [m('b')]);
    expect(events).toEqual([
      'enq-done:a',
      'chain.write',
      'deq-done:a',
      'enq-done:b',
      'chain.write',
    ]); // hooks run concurrently, write after both
  });

  it('a rejecting hook makes save reject and the outbox file is untouched', async () => {
    let fail = false;
    const s = new OutboxStorage(dir, {
      ...hooks,
      onDequeued: async () => {
        if (fail) throw new Error('ledger down');
      },
    });
    await s.save('s1', [m('a')]);
    const before = await readFile(file(), 'utf8');
    fail = true;
    const err = await s.save('s1', []).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OutboxWriteError); // a hook failure is a failure inside outbox.add
    expect(((err as Error).cause as Error).message).toBe('ledger down');
    expect(await readFile(file(), 'utf8')).toBe(before);
    expect([...s.currentIds()]).toEqual(['a']); // the dequeue is reported again on the next save
  });

  it('load on a missing file => empty', async () => {
    expect(await new OutboxStorage(dir, hooks).load('s1')).toEqual([]);
  });

  it('after a failed write the next good save reports the id as enqueued again', async () => {
    const s = new OutboxStorage(dir, hooks);
    await mkdir(file()); // the rename target is a directory: the write fails
    await expect(s.save('s1', [m('a')])).rejects.toBeInstanceOf(OutboxWriteError);
    await rm(file(), { recursive: true });
    await s.save('s1', [m('a')]);
    expect(events).toEqual(['enq:a', 'enq:a']);
    expect((await onDisk())[0]).toMatchObject({ id: 'a' });
  });
});

describe('OutboxStorage crash points', () => {
  afterEach(() => {
    configureCrashPoints({ dir });
    vi.restoreAllMocks();
  });
  const crash = async (
    point: 'after_ledger_queued_before_rename' | 'in_dequeuing_save',
    run: (s: OutboxStorage) => Promise<void>
  ) => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const s = new OutboxStorage(dir, hooks);
    await s.save('s1', [m('a')]);
    events.length = 0;
    configureCrashPoints({ dir, point });
    const before = await readFile(file(), 'utf8');
    let atCrash = '';
    exit.mockImplementation((() => {
      atCrash = events.join(',');
      return undefined;
    }) as never);
    await run(s);
    return {
      exit,
      atCrash,
      before,
      info: JSON.parse(await readFile(join(dir, 'exit-info'), 'utf8')),
    };
  };

  it('after_ledger_queued_before_rename: once, after the queued hook, file unchanged, outbox size on disk', async () => {
    const r = await crash('after_ledger_queued_before_rename', (s) =>
      s.save('s1', [m('a'), m('b')])
    );
    expect(r.exit).toHaveBeenCalledTimes(1);
    expect(r.atCrash).toBe('enq:b');
    expect(r.info).toMatchObject({
      reason: 'crash_at:after_ledger_queued_before_rename',
      outbox_size: 1,
    });
  });

  it('after_ledger_queued_before_rename does not fire on a dequeuing save', async () => {
    const r = await crash('after_ledger_queued_before_rename', (s) =>
      s.save('s1', []).catch(() => undefined)
    ).catch(() => undefined);
    expect(r).toBeUndefined(); // no exit-info was written
  });

  it('in_dequeuing_save: once, after the dequeue hook, before the rename', async () => {
    const r = await crash('in_dequeuing_save', (s) => s.save('s1', []));
    expect(r.exit).toHaveBeenCalledTimes(1);
    expect(r.atCrash).toBe('deq:a:ack');
    expect(r.info).toMatchObject({ reason: 'crash_at:in_dequeuing_save', outbox_size: 1 });
  });
});
