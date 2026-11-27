// The send path reads getUnsent() (mutation-dispatch-service) and getStale() (reconnection-service). An entry
// whose storage.save has not resolved must not be in either: sent and then lost in a crash before the save,
// the server applies a mutation this device no longer has (or a failed save resends one that was never durable).
import { describe, expect, it } from 'vitest';
import { OfflineQueue } from './offline-queue';
import { InMemoryQueueStorage } from './storage';

const mutation = (id: string) => ({
  id,
  baseVersion: 0,
  op: 'x.y',
  args: { a: 1 },
  timestamp: new Date('2024-01-01T00:00:00Z'),
  spaceId: 's1',
});

function gatedStorage() {
  const storage = new InMemoryQueueStorage();
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const save = storage.save.bind(storage);
  let held = true;
  storage.save = async (spaceId, queue) => {
    if (held) await gate;
    return save(spaceId, queue);
  };
  return {
    storage,
    release: () => {
      held = false;
      open();
    },
  };
}

describe('OfflineQueue durability on the send path', () => {
  it.each(['getUnsent', 'getStale'] as const)(
    '%s leaves out an entry whose save has not resolved',
    async (read) => {
      const { storage, release } = gatedStorage();
      const queue = new OfflineQueue('s1', storage);
      await queue.getQueue(); // loaded
      const adding = queue.add(mutation('m1'));
      await new Promise((r) => setTimeout(r, 0)); // add() has pushed and is waiting on save
      const pending =
        read === 'getUnsent' ? await queue.getUnsent() : await queue.getStale(0, Date.now() + 1);
      expect(pending.map((m) => m.id)).toEqual([]);
      release();
      await adding;
      const after =
        read === 'getUnsent' ? await queue.getUnsent() : await queue.getStale(0, Date.now() + 1);
      expect(after.map((m) => m.id)).toEqual(['m1']);
    }
  );
});
