import type { MutationPayload } from '@budgero/runtime';
import { log } from '../logging.js';
import { keyRef } from './canonical.js';
import type { Ledger, OpState } from '../platform/ledger.js';
import type { StateMachine } from '../state.js';

const DEQUEUED: ReadonlySet<OpState> = new Set(['acked', 'failed', 'skipped', 'dropped']);

export type WaitOutcome = 'all' | 'timeout' | 'reordered';

/**
 * Live ordering check, taken on the outbox dequeue observation: an op is "in order" only
 * if the server acked it with exactly base+i. Anything else (gap, 0, no recorded version = implicit
 * ack) means a peer mutation was ordered between ours ⇒ `reordered`.
 */
export class Verdicts {
  private readonly versions = new Map<string, number>(); // opId -> version from onMutationAck

  private readonly expected = new Map<string, number>(); // opId -> base + i

  private readonly listeners = new Set<() => void>();

  private maxAck = 0;

  constructor(
    private readonly d: { ledger: Ledger; sm: StateMachine; onReordered(key: string): void }
  ) {}

  onMutationAck(id: string, version: number): void {
    this.maxAck = Math.max(this.maxAck, version);
    const state = this.d.ledger.byOpId(id)?.ops.find((o) => o.opId === id)?.state;
    if (state !== undefined && DEQUEUED.has(state)) return; // duplicate ack of a dequeued op: nothing will consume it
    this.versions.set(id, version);
  }

  /** Highest version among own acks: the cursor can lag one own ack. */
  highestAck(): number {
    return this.maxAck;
  }

  onEnqueued(entry: MutationPayload): Promise<void> {
    return this.d.ledger.setOpState(entry.id, { state: 'queued', entry });
  }

  /** The ops this execution issued, in send order. */
  expect(key: string, base: number, opIds: string[]): void {
    opIds.forEach((id, i) => this.expected.set(id, base + i + 1));
    log('debug', 'verdict: expecting versions', { record: keyRef(key), base, count: opIds.length });
  }

  // no await before the upsert: the in-memory verdict, state and callback are synchronous
  async onDequeued(id: string, cause: 'ack' | 'drop'): Promise<void> {
    const version = this.versions.get(id);
    const want = this.expected.get(id);
    this.versions.delete(id);
    this.expected.delete(id);
    const rec = this.d.ledger.byOpId(id);
    const op = rec?.ops.find((o) => o.opId === id);
    if (!rec || !op) return this.notify();
    // terminal: settled by reconcile/admin drop, or a previous attempt whose ledger write failed (memory is
    // ahead of disk): persist again so this save never renames the outbox past an unsaved verdict
    if (DEQUEUED.has(op.state)) return this.d.ledger.save().then(() => this.notify());
    if (cause === 'drop') return this.notify(); // the admin route writes `dropped` itself
    op.state = 'acked';
    if (version !== undefined) op.version = version;
    let reordered = false;
    if (op.drained)
      op.result = null; // startup drain: plain ack, entry kept, no verdict
    else if (!rec.reordered) {
      // shortcut: an op with no expectation (never expect()'d in this process) is judged by its position in
      // the record; exact for a first execution, conservative (may flag reordered) for a re-execution
      const expectedVersion = want ?? rec.base + rec.ops.indexOf(op) + 1;
      reordered = version === undefined || version === 0 || version !== expectedVersion;
    }
    if (reordered) {
      rec.reordered = true;
      for (const o of rec.ops) {
        if (!o.create) continue;
        o.result = null;
        o.requery = true;
      }
      log('warn', 'write reordered: a peer mutation was ordered between ours', {
        record: keyRef(rec.key),
        opId: id,
        version,
        expected: want,
      });
    }
    const write = this.d.ledger.upsert(rec); // in-memory update is synchronous
    if (reordered) {
      this.d.sm.set('restoring', 'reordered');
      this.d.onReordered(rec.key);
    }
    await write;
    this.notify();
  }

  /** `stopOnReordered`: false for a retry, whose queued ops are waited on even in a reordered record. */
  waitDequeued(opIds: string[], ms: number, stopOnReordered = true): Promise<WaitOutcome> {
    return new Promise((resolve) => {
      const check = () => {
        const ops = opIds.map((id) => this.d.ledger.byOpId(id));
        const outcome: WaitOutcome | undefined =
          stopOnReordered && ops.some((r) => r?.reordered)
            ? 'reordered'
            : ops.every((r, i) => {
                  const state = r?.ops.find((o) => o.opId === opIds[i])?.state;
                  return state !== undefined && DEQUEUED.has(state); // an unknown op never counts as dequeued
                })
              ? 'all'
              : undefined;
        if (outcome) done(outcome);
      };
      const done = (outcome: WaitOutcome) => {
        clearTimeout(timer);
        this.listeners.delete(check);
        resolve(outcome);
      };
      const timer = setTimeout(() => done('timeout'), ms);
      this.listeners.add(check);
      check();
    });
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }
}
