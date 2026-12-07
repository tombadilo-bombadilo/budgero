import { describe, expect, it, vi } from 'vitest';
import { OfflineQueue } from './offline-queue';
import { InMemoryQueueStorage } from './storage';
import { RuntimeContextFactory } from '../coordinator/runtime-context-factory';

function mutation(id: string) {
  return {
    id,
    baseVersion: 0,
    op: 'x.y',
    args: { a: 1 },
    timestamp: new Date('2024-01-01T00:00:00Z'),
    spaceId: 's1',
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('OfflineQueue persisting', () => {
  it('an entry is not sendable until storage.save resolves', async () => {
    const storage = new InMemoryQueueStorage();
    const gate = deferred();
    vi.spyOn(storage, 'save').mockReturnValue(gate.promise);
    const queue = new OfflineQueue('s1', storage);
    const addPromise = queue.add(mutation('m1'));
    await Promise.resolve(); // let add() pass ensureLoaded and push (save is pending)
    await queue.getQueue();
    expect(queue.getSendable()).toEqual([]);
    expect(await queue.getQueue()).toHaveLength(1);
    expect(await queue.getUnsent()).toEqual([]);
    expect(await queue.getStale(0)).toEqual([]);

    gate.resolve();
    await addPromise;
    expect(queue.getSendable()).toHaveLength(1);
    expect(await queue.getUnsent()).toHaveLength(1);
  });

  it('nothing behind a held entry is sendable (FIFO); a later resolved save (which wrote m1 too) releases both', async () => {
    const storage = new InMemoryQueueStorage();
    const gate1 = deferred();
    const gate2 = deferred();
    vi.spyOn(storage, 'save').mockReturnValueOnce(gate1.promise).mockReturnValueOnce(gate2.promise);
    const queue = new OfflineQueue('s1', storage);
    await queue.getQueue();

    const first = queue.add(mutation('m1'));
    const second = queue.add(mutation('m2'));
    await Promise.resolve();
    expect(await queue.getQueue()).toHaveLength(2);
    expect(queue.getSendable()).toEqual([]);
    expect(await queue.getUnsent()).toEqual([]);

    gate2.resolve();
    await second;
    expect(queue.getSendable().map((m) => m.id)).toEqual(['m1', 'm2']);
    gate1.resolve();
    await first;
    expect(queue.getSendable().map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('a rejected save keeps the id in persisting', async () => {
    const storage = new InMemoryQueueStorage();
    vi.spyOn(storage, 'save').mockRejectedValue(new Error('disk full'));
    const queue = new OfflineQueue('s1', storage);

    await expect(queue.add(mutation('m1'))).rejects.toThrow('disk full');
    expect(queue.getSendable()).toEqual([]);
    expect(await queue.getQueue()).toHaveLength(1);
    expect(await queue.getUnsent()).toEqual([]);
    expect(await queue.getStale(0)).toEqual([]);
  });

  it('a later save that resolves releases the ids it persisted (rejected first save no longer holds the queue)', async () => {
    const storage = new InMemoryQueueStorage();
    const save = vi.spyOn(storage, 'save').mockRejectedValueOnce(new Error('disk full'));
    const queue = new OfflineQueue('s1', storage);

    await expect(queue.add(mutation('m1'))).rejects.toThrow('disk full');
    await queue.add(mutation('m2'));
    expect(save.mock.calls[1][1].map((m) => m.id)).toEqual(['m1', 'm2']); // m1 is on disk now
    expect(queue.getSendable().map((m) => m.id)).toEqual(['m1', 'm2']);
    expect((await queue.getUnsent()).map((m) => m.id)).toEqual(['m1', 'm2']);
    expect((await queue.getStale(0)).map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('a save does not release an id pushed after its snapshot', async () => {
    const storage = new InMemoryQueueStorage();
    const gate1 = deferred();
    const gate2 = deferred();
    vi.spyOn(storage, 'save').mockReturnValueOnce(gate1.promise).mockReturnValueOnce(gate2.promise);
    const queue = new OfflineQueue('s1', storage);
    await queue.getQueue();

    const first = queue.add(mutation('m1'));
    const second = queue.add(mutation('m2')); // pushed while m1's save is in flight
    await Promise.resolve();
    gate1.resolve();
    await first;
    expect(queue.getSendable().map((m) => m.id)).toEqual(['m1']);
    gate2.resolve();
    await second;
    expect(queue.getSendable().map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('clear() and setQueue() empty persisting', async () => {
    const storage = new InMemoryQueueStorage();
    vi.spyOn(storage, 'save').mockRejectedValueOnce(new Error('disk full'));
    const queue = new OfflineQueue('s1', storage);
    const held = () => (queue as unknown as { persisting: Set<string> }).persisting.size;

    await expect(queue.add(mutation('m1'))).rejects.toThrow('disk full');
    expect(held()).toBe(1);
    await queue.clear();
    expect(held()).toBe(0);

    vi.spyOn(storage, 'save').mockRejectedValueOnce(new Error('disk full'));
    await expect(queue.add(mutation('m2'))).rejects.toThrow('disk full');
    expect(held()).toBe(1);
    await queue.setQueue([mutation('m2')]);
    expect(held()).toBe(0);
    expect(queue.getSendable().map((m) => m.id)).toEqual(['m2']);
  });

  it('coordinator passes deps.queueStorage to new OfflineQueue', async () => {
    const queueStorage = new InMemoryQueueStorage();
    const load = vi.spyOn(queueStorage, 'load');
    const factory = new RuntimeContextFactory({ queueStorage } as never);
    const ctx = factory.createOnlineContext({
      spaceId: 'space_1',
      generation: 1,
      db: {} as never,
      encryption: {} as never,
      passphrase: 'p',
      hydratedFromServer: true,
      localPersistenceCipher: {} as never,
      onRemoteMutation: vi.fn(async () => undefined),
      onSyncConnectionChange: vi.fn(),
    } as never);
    await ctx.offlineQueue.getQueue();
    expect(load).toHaveBeenCalledWith('space_1');
  });
});
