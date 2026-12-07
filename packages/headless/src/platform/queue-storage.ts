import { join } from 'node:path';
import { deserializeMutation, type MutationPayload, type QueueStorage } from '@budgero/runtime';
import { crashAt } from '../crash-points.js';
import { ConfigError } from '../errors.js';
import { FileChain, readJsonOrAbsent } from './files.js';

export class OutboxRejectedError extends Error {
  constructor() {
    super('outbox saves rejected');
    this.name = 'OutboxRejectedError';
  }
}

/** A failed `outbox.json` write inside save(): the entry's durability is unknown (`outbox.add`). */
export class OutboxWriteError extends Error {
  constructor(cause: unknown) {
    super('outbox write failed', { cause });
    this.name = 'OutboxWriteError';
  }
}

export interface OutboxHooks {
  onEnqueued(entry: MutationPayload): Promise<void> | void;
  onDequeued(id: string, cause: 'ack' | 'drop'): Promise<void> | void;
  onClear(): void;
  /** A failed save that removes entries (an ack or a drop): awaited before the rejection (halts durable_write_failed). */
  onDurableFailure?(err: unknown): Promise<void> | void;
}

/** Durable outbox (`outbox.json`) that reports enqueue/dequeue to the ledger before each rename. */
export class OutboxStorage implements QueueStorage {
  readonly chain: FileChain;

  private lastSavedIds = new Set<string>();

  private latest: MutationPayload[] = []; // last queue handed to save (base for dropIds)

  private others: MutationPayload[] = []; // entries of other spaces, kept verbatim

  private spaceId: string | undefined;

  private readonly pendingDrops = new Set<string>();

  private rejected = false;

  private readonly path: string;

  constructor(
    dir: string,
    private readonly hooks: OutboxHooks
  ) {
    this.path = join(dir, 'outbox.json');
    this.chain = new FileChain(this.path, 0o600); // holds decrypted args
  }

  async load(spaceId: string): Promise<MutationPayload[]> {
    const raw = await readJsonOrAbsent<unknown>(this.path);
    if (raw !== undefined && !Array.isArray(raw)) throw new ConfigError('config:outbox.json');
    const all = ((raw ?? []) as Record<string, unknown>[]).map((m) =>
      deserializeMutation(m, spaceId)
    );
    const mine = all.filter((e) => e.spaceId === spaceId);
    this.others = all.filter((e) => e.spaceId !== spaceId);
    this.spaceId = spaceId;
    this.latest = mine;
    this.lastSavedIds = new Set(mine.map((e) => e.id));
    return mine;
  }

  async save(spaceId: string, queue: MutationPayload[]): Promise<void> {
    if (this.rejected) throw new OutboxRejectedError();
    return this.write(spaceId, queue);
  }

  private async write(spaceId: string, queue: MutationPayload[]): Promise<void> {
    this.spaceId = spaceId;
    this.latest = [...queue];
    const ids = new Set(queue.map((e) => e.id));
    // hooks fire synchronously and are awaited before the outbox rename: `queued` precedes it, `acked`
    // lands before the save resolves; a rejecting hook leaves the file and the diff untouched
    // a failed write leaves lastSavedIds stale: a later good save re-reports the id as enqueued (ledger unknown -> queued); the entry is then durable, so that is true
    const pending: (Promise<void> | void)[] = [];
    for (const e of queue) if (!this.lastSavedIds.has(e.id)) pending.push(this.hooks.onEnqueued(e));
    for (const id of this.lastSavedIds) {
      if (ids.has(id)) continue;
      pending.push(this.hooks.onDequeued(id, this.pendingDrops.has(id) ? 'drop' : 'ack'));
    }
    // a hook failure (ledger write) is a failure inside outbox.add as much as the rename is
    // a failed dequeue must not reach upstream as a remote apply failure (our own echo): halt first, entry stays on disk
    const removes = [...this.lastSavedIds].some((i) => !ids.has(i));
    const wrap = async (e: unknown): Promise<never> => {
      if (removes) await this.hooks.onDurableFailure?.(e);
      throw new OutboxWriteError(e);
    };
    await Promise.all(pending).catch(wrap);
    // the ledger already says queued/acked; the file (lastSavedIds) does not yet
    if (ids.size > this.lastSavedIds.size || [...ids].some((i) => !this.lastSavedIds.has(i)))
      crashAt('after_ledger_queued_before_rename', this.lastSavedIds.size);
    if (removes) crashAt('in_dequeuing_save', this.lastSavedIds.size);
    await this.chain.write([...this.others, ...queue]).catch(wrap);
    // only after the write: a failed drop must still report 'drop' on the next save
    for (const id of this.lastSavedIds) if (!ids.has(id)) this.pendingDrops.delete(id);
    this.lastSavedIds = ids;
  }

  async clear(_spaceId: string): Promise<void> {
    this.hooks.onClear(); // file untouched: the caller halts queue_cleared
  }

  /** Every later save() rejects; dropIds() still writes. */
  rejectSaves(): void {
    this.rejected = true;
  }

  /** Admin drop: runs after rejectSaves(), so it bypasses the rejection. */
  async dropIds(ids: string[]): Promise<void> {
    const drop = new Set(ids);
    for (const id of drop) if (this.lastSavedIds.has(id)) this.pendingDrops.add(id);
    await this.write(
      this.spaceId ?? '',
      this.latest.filter((e) => !drop.has(e.id))
    );
  }

  /** Ids of the last queue handed to save, in queue order (the send window's order). */
  queueOrder(): string[] {
    return this.latest.map((e) => e.id);
  }

  currentIds(): Set<string> {
    return new Set(this.lastSavedIds);
  }
}
