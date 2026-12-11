import type { MutationSpec } from '@budgero/runtime';
import { json, type Result } from '../api/result.js';
import type { HaltReason } from '../exit-codes.js';
import { Mutex } from '../locks.js';
import { crashAt } from '../crash-points.js';
import { log } from '../logging.js';
import { countHalts, recordHalt } from '../platform/halts.js';
import type { Ledger, LedgerRecord } from '../platform/ledger.js';
import { OutboxWriteError } from '../platform/queue-storage.js';
import type { ExitCode, StateMachine } from '../state.js';
import { bodyHash, keyRef, newNonce, opIdFor } from './canonical.js';
import { answerBody, decide } from './ledger-rules.js';
import type { Verdicts } from './verdict.js';

const WAIT_MS = 30_000; // how long a request waits on its dequeues
const APPLY_THROW_LIMIT = 5; // more than 5 exits 76 in 10 min ⇒ 429
const APPLY_THROW_WINDOW_MS = 600_000;

export interface WriteRequest {
  key: string;
  method: string;
  path: string;
  body: unknown;
  /** Validated by the route (policy + schema). */
  ops: { op: string; args: Record<string, unknown>; create: boolean }[];
  generated?: { transferId?: string; deleted?: number[] };
  /** Fixed op ids (one per op) instead of the nonce-derived ones: the push-queue drain reuses the web app's id. */
  opIds?: string[];
}

export interface EngineDeps {
  sm: StateMachine;
  ledger: Ledger;
  verdicts: Verdicts;
  applyPhaseLock: Mutex;
  dir: string;
  /** Current outbox size, for exit-info at a crash point. */
  outbox?(): number;
  quarantine: { blocking(): boolean };
  diagnostics(): {
    cursor: number;
    catchUpInProgress: boolean;
    pendingCount: number;
    connected: boolean;
    receiveIdle: boolean;
  } | null;
  blobCheckPassed(): boolean;
  /** One op through the U6 pipeline; `onPrepared` fires after prepare, before execute. */
  run(spec: MutationSpec, onPrepared: () => void): Promise<{ result: unknown }>;
  exit(code: ExitCode, reason: string): void;
  halt(reason: HaltReason): Promise<void>;
}

type InFlight = {
  key: string;
  executed: boolean;
  landed: string[];
  settle(r: Result | 'all'): void;
};

/** One write request at a time, from the idempotency ledger to the answer. */
export class WriteEngine {
  private readonly writeLock = new Mutex();

  private readonly inFlight = new Set<InFlight>(); // requests waiting on dequeues (step 5 or a ledger wait)

  constructor(private readonly d: EngineDeps) {}

  async execute(req: WriteRequest): Promise<Result> {
    const hash = bodyHash(req.method, req.path, req.body);
    for (;;) {
      const release = await this.writeLock.acquire();
      try {
        const rec = this.d.ledger.byKey(req.key);
        if (rec?.reordered && rec.bodyHash === hash && rec.ops.some((o) => o.state === 'intent')) {
          for (const o of rec.ops) if (o.state === 'intent') o.state = 'skipped'; // one ledger write
          await this.d.ledger
            .upsert(rec)
            .catch((err) =>
              log('error', 'ledger skip write failed', { record: keyRef(req.key), err })
            );
        }
        const d = decide(rec, hash);
        if (d.kind === 'key_reuse') return json(422, { error: 'key_reuse' });
        if (d.kind === 'answer') return json(d.status, d.body);
        // nothing moves in outbox_blocked
        if (d.kind !== 'proceed' && this.d.sm.state === 'outbox_blocked')
          return json(202, answerBody(rec!, { status: 'blocked' }));
        if (d.kind === 'wait') {
          release(); // other requests run while this one waits on its queued ops
          const r = await this.track(req.key, d.opIds, false);
          if (r !== 'all') return r;
          continue; // dequeued: decide again (an intent op behind them is re-executed)
        }
        return await this.apply(req, hash, rec, d.kind === 'reexecute' ? d.fromIndex : 0);
      } finally {
        // once an exit is scheduled the write lock is held until the process ends. A halt never exits
        // (and clears `scheduled`): its gate stays closed and retries still answer from the ledger, so a halt
        // that cancels the scheduled exit releases the held lock
        if (this.d.sm.scheduled === null) release();
        else
          this.d.sm.onStateChange((s) => {
            if (s === 'halted') release();
          });
      }
    }
  }

  /** A ledger record exists for this Idempotency-Key. */
  hasRecord(key: string): boolean {
    return this.d.ledger.byKey(key) !== undefined;
  }

  /** Rebuild: answer every request still waiting on dequeues at once. */
  async answerInFlight(): Promise<void> {
    for (const f of [...this.inFlight]) f.settle(this.fromRecord(f.key, f.executed));
    // shortcut: one macrotask lets the server write the answer before the exit; upgrade to a flush ack from
    // the HTTP layer if responses are ever streamed
    await new Promise((r) => setImmediate(r));
  }

  /** Rebuild (76): the triggering request's landed ops dequeue, or `ms` passes. */
  async waitLandedDequeues(ms: number): Promise<void> {
    await this.d.verdicts.waitDequeued(
      [...this.inFlight].flatMap((f) => f.landed),
      ms
    );
  }

  /**
   * Waits for `opIds` to dequeue (30 s), answerable early by answerInFlight; 'all' = every op dequeued.
   * `executed`: ops this process just landed, which the 76 rebuild waits for (a ledger waiter's are not).
   */
  private track(key: string, opIds: string[], executed: boolean): Promise<Result | 'all'> {
    return new Promise((resolve) => {
      const f: InFlight = {
        key,
        executed,
        landed: executed ? opIds : [],
        settle: (r) => {
          this.inFlight.delete(f);
          resolve(r);
        },
      };
      this.inFlight.add(f);
      void this.d.verdicts
        .waitDequeued(opIds, WAIT_MS, executed)
        .then((o) => f.settle(o === 'all' ? 'all' : this.fromRecord(key, executed)));
    });
  }

  /** Steps 2–5 under the apply-phase lock; `from` is the first 0-based op index to execute. */
  private async apply(
    req: WriteRequest,
    hash: string,
    prev: LedgerRecord | undefined,
    from: number
  ): Promise<Result> {
    const { sm, ledger, verdicts } = this.d;
    if (req.ops.length === 0) return json(422, { error: 'schema', field: 'body' }); // a record always has an op; ledger answers came first
    const releaseApply = await this.d.applyPhaseLock.acquire();
    try {
      const closed = this.gate();
      if (closed) return closed;
      if (
        (await countHalts(this.d.dir, 'apply_throw', APPLY_THROW_WINDOW_MS)) > APPLY_THROW_LIMIT
      ) {
        return json(429, { error: 'rebuild_window' });
      }
      const base = Math.max(this.d.diagnostics()!.cursor, verdicts.highestAck());
      const nonce = prev?.nonce ?? newNonce();
      const rec: LedgerRecord = prev
        ? { ...prev, base } // re-execution: same opIds, base refreshed
        : {
            key: req.key,
            bodyHash: hash,
            nonce,
            base,
            reordered: false,
            partial: false,
            generated: req.generated ?? {},
            ops: req.ops.map((o, i) => ({
              opId: req.opIds?.[i] ?? opIdFor(nonce, i + 1),
              state: 'intent' as const,
              ...(o.create ? { create: true } : {}),
            })),
          };
      await ledger.upsert(rec);
      crashAt('after_ledger_intent', this.d.outbox?.());
      const todo = rec.ops
        .map((o, i) => (i >= from && o.state === 'intent' ? i : -1))
        .filter((i) => i >= 0);
      verdicts.expect(
        req.key,
        base,
        todo.map((i) => rec.ops[i]!.opId)
      );

      const landed: string[] = [];
      let fail: { i: number; phase: 'prepare' | 'apply' | 'outbox'; reason?: string } | undefined;
      for (const i of todo) {
        const { opId } = rec.ops[i]!;
        let prepared = false;
        try {
          const out = await this.d.run(
            { op: req.ops[i]!.op, payload: req.ops[i]!.args, idempotencyKey: opId },
            () => {
              prepared = true;
            }
          );
          landed.push(opId);
          void ledger
            .setOpState(opId, { result: out.result })
            .catch((err) => log('error', 'ledger result write failed', { opId, err }));
        } catch (err) {
          const phase = err instanceof OutboxWriteError ? 'outbox' : prepared ? 'apply' : 'prepare';
          // apply left partial writes in memory: no new write may pass the gate
          if (phase === 'apply') sm.set('restoring', 'apply_throw');
          // name + code only: an op's message can carry user data (payee names, memos)
          const e = err as { name?: unknown; code?: unknown };
          log('error', 'write op threw', {
            record: keyRef(req.key),
            opId,
            index: i + 1,
            phase,
            err: { name: e?.name, code: e?.code },
          });
          fail = { i, phase, reason: domainReason(err) };
          break;
        }
      }

      if (fail) {
        const r = ledger.byKey(req.key)!;
        r.ops[fail.i]!.state = fail.phase === 'outbox' ? 'unknown' : 'failed';
        // returned to the caller (the local client that sent the request), never logged
        if (fail.phase !== 'outbox' && fail.reason) r.ops[fail.i]!.reason = fail.reason;
        for (const o of r.ops.slice(fail.i + 1)) o.state = 'skipped';
        if (fail.i > 0) r.partial = true;
        // the consequence is decided before the write, so a failing ledger write cannot skip it
        if (fail.phase === 'outbox') void this.d.halt('outbox_write_failed');
        if (fail.phase === 'apply') this.d.exit(76, 'apply_throw'); // the rebuild waits for the apply-phase lock
        await ledger
          .upsert(r)
          .catch((err) =>
            log('error', 'ledger failure write failed', { record: keyRef(req.key), err })
          ); // memory is updated
        // counted for the 429 window; after the ledger write (nothing may land between reading `r` and it) and
        // under the apply-phase lock, so it is on disk before the rebuild exits
        if (fail.phase === 'apply')
          await recordHalt(this.d.dir, 'apply_throw').catch((err) =>
            log('error', 'halts.log append failed', { reason: 'apply_throw', err })
          );
        if (fail.phase === 'outbox') return json(202, answerBody(r, { status: 'unknown' }));
      }
      // armed before the apply-phase lock is released, so a rebuild waiting on it finds this request
      // returned, not awaited: the finally releases the apply-phase lock now, not after the dequeue wait
      return this.track(req.key, landed, true).then((r) =>
        r === 'all' ? this.fromRecord(req.key, true) : r
      );
    } finally {
      releaseApply();
    }
  }

  /** The write gate; undefined when open. */
  private gate(): Result | undefined {
    const g = this.d.diagnostics();
    const blocking = this.d.quarantine.blocking();
    const open =
      this.d.sm.state === 'live' &&
      !!g &&
      !g.catchUpInProgress &&
      g.pendingCount === 0 &&
      g.connected &&
      g.receiveIdle &&
      this.d.blobCheckPassed() &&
      !blocking;
    if (open) return undefined;
    return json(503, {
      error: (g?.pendingCount ?? 0) > 0 ? 'pending' : blocking ? 'quarantine_pending' : 'not_ready',
    });
  }

  /**
   * The record's answer now: reordered at once for the request that executed the ops, a settled
   * rule answer, else 202 pending (never 200 unacked). A retry of a reordered record still waiting on
   * queued ops waits on them.
   */
  private fromRecord(key: string, executed: boolean): Result {
    const rec = this.d.ledger.byKey(key)!;
    if (
      rec.reordered &&
      (executed || !rec.ops.some((o) => o.state === 'queued' || o.state === 'intent'))
    )
      return json(
        200,
        answerBody(
          rec,
          rec.ops.some((o) => o.state === 'failed' || o.state === 'skipped')
            ? { partial: true }
            : {}
        )
      );
    const d = decide(rec, rec.bodyHash);
    // a drop answers 202 to the request in flight; the retry gets the 409
    if (d.kind === 'answer' && d.status !== 409) return json(d.status, d.body);
    return json(202, answerBody(rec, { status: 'pending' }));
  }
}

/** Core's user-facing refusal (ValidationError, NotFoundError: written for the app's toasts), else undefined. */
function domainReason(err: unknown): string | undefined {
  for (
    let e = err as { name?: unknown; message?: unknown; cause?: unknown } | undefined, n = 0;
    e && n < 4;
    n++
  ) {
    if (
      (e.name === 'ValidationError' || e.name === 'NotFoundError') &&
      typeof e.message === 'string' &&
      e.message
    )
      return e.message.slice(0, 500);
    e = e.cause as typeof e;
  }
  return undefined;
}
