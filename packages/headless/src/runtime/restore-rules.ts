import type { RuntimeCoordinatorDeps } from '@budgero/runtime';
import type { HaltReason } from '../exit-codes.js';
import { log } from '../logging.js';
import type { Mutex } from '../locks.js';
import type { ExitCode, StateMachine } from '../state.js';
import type { HaltLogReason } from '../platform/halts.js';
import type { Quarantine } from '../platform/quarantine.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const INPROC_BUDGET = 50;

export interface RestoreRulesDeps {
  sm: StateMachine;
  applyPhaseLock: Mutex;
  quarantine: Quarantine;
  halts: {
    record(reason: HaltLogReason): Promise<void>;
    count(reason: HaltLogReason, windowMs: number): Promise<number>;
  };
  /** In-memory outbox length (getQueue().length). */
  outboxSize(): number;
  http: {
    lastBlobBound(): { present: boolean; value?: number };
    lastDatabaseState(): { mutation_version?: number } | undefined;
  };
  /** sm.halt + coordinator.halt + halts.log. */
  halt(reason: HaltReason): Promise<void>;
  /** sm.scheduleExit + rebuild (which waits the apply-phase lock). */
  exit(code: ExitCode, reason: string): void;
  settledAfterRestore(): Promise<void>;
}

type RestoreInfo = Parameters<NonNullable<RuntimeCoordinatorDeps['beforeRestore']>>[0];
type Mutation = { id?: string; version?: number; op?: string };

// catchUpFailureKey (sync-transport): id, or version:N for an id-less mutation
const keyOf = (m: Mutation) => m.id || `version:${m.version}`;

/**
 * Restore table, failure episode and tainted entries (recorded while the outbox was non-empty).
 * Every state change goes through the StateMachine.
 */
export class RestoreRules {
  /** Upstream's onQuarantined carries {id, version} only; the op comes with the willQuarantine failure just before it. */
  private quarantining: { key: string; op?: string } | undefined;

  constructor(private readonly d: RestoreRulesDeps) {}

  /** Halts durable_write_failed, then rethrows the write error. */
  private durableWriteFailed = async (cause: unknown): Promise<never> => {
    log('error', 'durable write failed inside a hook', { err: cause });
    await this.d.halt('durable_write_failed');
    throw cause;
  };

  /** For fire-and-forget hooks: a failed durable write halts, no rethrow (nobody awaits it). */
  guardWrite(write: Promise<void>): void {
    write.catch((cause) => this.durableWriteFailed(cause)).catch(() => {});
  }

  private tainted(): boolean {
    return this.d.outboxSize() > 0;
  }

  async onRemoteApplyFailed(
    m: Mutation,
    _err: unknown,
    _path: 'live' | 'catch_up',
    preceding: number,
    willQuarantine: boolean
  ): Promise<void> {
    const { sm } = this.d;
    if (sm.haltReason !== undefined) return; // halted (e.g. our own echo's dequeue save failed): nothing to record
    const tainted = this.tainted();
    if (willQuarantine) this.quarantining = { key: keyOf(m), op: m.op };
    else {
      // upstream will restore: first transition opens the episode; a later failure keeps its priorState
      sm.openEpisode(sm.state);
      sm.episode!.applyDirty = true;
      sm.set('restoring', 'remote_apply_failed');
    }
    // awaited: upstream moves the cursor only after this hook resolves; a throw aborts its receive chain
    await this.d.quarantine.failures
      .upsert({ key: keyOf(m), version: m.version ?? 0, precedingVersion: preceding, tainted })
      .catch(this.durableWriteFailed);
  }

  onQuarantined(m: Mutation, err: unknown): void {
    if (this.d.sm.haltReason !== undefined) return;
    const key = keyOf(m);
    const op = m.op ?? (this.quarantining?.key === key ? this.quarantining.op : undefined);
    this.quarantining = undefined;
    const tainted = this.tainted();
    const e = err instanceof Error ? err : new Error(String(err));
    this.guardWrite(
      this.d.quarantine.upsert({
        key,
        id: m.id,
        version: m.version,
        op,
        error: { name: e.name, message: e.message },
        at: new Date().toISOString(),
        tainted,
      })
    );
    this.guardWrite(this.d.quarantine.failures.remove(key));
    this.d.halts
      .record('quarantine')
      .catch((cause) => log('error', 'quarantine: halts.log append failed', { key, err: cause }));
    if (tainted) return; // the 77 after settledAfterRestore rebuilds anyway
    this.d.sm.set('restoring', 'quarantine');
    this.d.exit(77, 'quarantine');
  }

  async beforeRestore({ reason }: RestoreInfo): Promise<void> {
    const { sm } = this.d;
    if (sm.haltReason !== undefined) return;
    if (reason !== 'catchup_unsafe') {
      // out_of_band, or another caller: never await settledAfterRestore (same socket, it never resolves)
      // scheduled at once (freezes restoring; rebuild waits the lock); the restore itself still waits the lock
      sm.set('restoring', 'restore_out_of_band');
      this.d.exit(77, 'restore_out_of_band');
      await this.d.applyPhaseLock.waitIdle();
      return;
    }
    // taken now: markRestorePending ran just before this hook, so this is the post-restore connection's
    const settled = this.d.settledAfterRestore();
    sm.recordQueuedAtRestore(0); // opens a clean episode with the current priorState unless one is open
    sm.set('restoring', 'restore_inproc');
    await this.d.applyPhaseLock.waitIdle();
    sm.recordQueuedAtRestore(this.d.outboxSize());
    void settled.then(() => this.onSettledAfterRestore());
    try {
      await this.d.halts.record('restore_inproc');
      if ((await this.countInproc24h()) > INPROC_BUDGET) await this.d.halt('restore_loop');
    } catch (e) {
      log('error', 'restore_inproc accounting failed', { err: e });
    }
  }

  onRestoreCompleted(): void {
    this.d.sm.clearApplyDirty();
    if (this.d.http.lastBlobBound().present) return;
    const mv = this.d.http.lastDatabaseState()?.mutation_version;
    if (typeof mv !== 'number')
      this.d.exit(77, 'restore_state_unavailable'); // missing/null: transport, not a halt
    else if (mv !== 0) void this.d.halt('bootstrap_failed:unbound_blob');
  }

  onSettledAfterRestore(): void {
    const { sm } = this.d;
    const ep = sm.episode;
    if (!ep || sm.haltReason !== undefined || sm.scheduled) return;
    if (ep.applyDirty) {
      this.d.exit(77, 'episode_unfinished'); // the restore never completed: partial writes remain
      return;
    }
    if (ep.queuedAtRestore > 0) {
      this.d.exit(77, 'restore_queued');
      return;
    }
    sm.set(sm.closeEpisodeTo(), 'restore_settled');
    if (sm.startupDrain && this.d.outboxSize() === 0) this.d.exit(75, 'drain_ended');
  }

  onSocketOpenOrClose(): void {
    if (this.d.sm.episode?.applyDirty) this.d.exit(77, 'episode_unfinished');
  }

  countInproc24h(): Promise<number> {
    return this.d.halts.count('restore_inproc', DAY_MS);
  }
}
