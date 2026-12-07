import { randomUUID } from 'node:crypto';
import {
  ExternalKeyMismatchError,
  NoAcceptedSpacesError,
  NoWorkspaceToActivateError,
  RuntimeCoordinator,
  type MutationSpec,
  type RuntimeCoordinatorDeps,
  type SpaceActivationOutcome,
  type SpaceSummary,
} from '@budgero/runtime';
import {
  executeMutationOp,
  getUndoSpec,
  getInvalidatesForOp,
  isUnrecordedOp,
  runMutationPipeline,
} from '@budgero/ops';
import { setRuntime } from '@budgero/ops/runtime';
import { crashAt } from '../crash-points.js';
import type { HaltReason } from '../exit-codes.js';
import type { Mutex } from '../locks.js';
import { log } from '../logging.js';
import { rebuild as defaultRebuild, type RebuildCtx } from '../rebuild.js';
import type { ExitCode, StateMachine } from '../state.js';
import {
  createHeadlessDatabase,
  headlessMigrationRunner,
  lastLoaderError,
  resetLoaderError,
} from '../platform/database.js';
import type { FileChain } from '../platform/files.js';
import { countHalts, recordHalt } from '../platform/halts.js';
import { classifyFailure, throwingUploadBlob, type HeadlessHttp } from '../platform/http.js';
import type { Ledger } from '../platform/ledger.js';
import type { Quarantine } from '../platform/quarantine.js';
import type { OutboxStorage } from '../platform/queue-storage.js';
import { servicesFor } from '../platform/services.js';
import { buildWebSocketUrl } from '../platform/websocket.js';
import type { NackStatus, SendWindow } from '../writes/send-window.js';
import { RestoreRules } from './restore-rules.js';

export type CoordinatorHttp = Pick<
  HeadlessHttp,
  | 'getDatabaseState'
  | 'downloadBlob'
  | 'listSpaces'
  | 'getProfile'
  | 'checkApiHealth'
  | 'lastBlobBound'
  | 'lastDatabaseState'
>;

export interface CoordinatorCtx {
  dir: string;
  baseUrl: string;
  spaceId: string;
  spaceKey: Uint8Array;
  sm: StateMachine;
  applyPhaseLock: Mutex;
  http: CoordinatorHttp;
  getToken(): Promise<string | null>;
  /** The durable outbox (queueStorage): own mutations survive a restart until acked. */
  outbox: OutboxStorage;
  /**
   * Records the server version of an own ack (Verdicts); awaited by the runtime before the dequeue save.
   * A throw skips the ack and the entry is re-sent, so a repeated ack for the same id must be tolerated.
   */
  onMutationAck?(id: string, version: number): Promise<void> | void;
  /** Nack handling; absent ⇒ nacks are only logged by the runtime. */
  writes?: { window: SendWindow; ledger: Ledger; status: NackStatus };
  quarantine: Quarantine;
  chains: FileChain[];
  startedAt: number;
  /** The write engine's hooks for the rebuild; absent ⇒ no request ever waits. */
  writesInFlight?: {
    answerInFlight(): Promise<void>;
    waitLandedDequeues(ms: number): Promise<void>;
  };
  /** Test seam; defaults to rebuild(). */
  rebuild?: (ctx: RebuildCtx) => Promise<never>;
}

const DECRYPT = /decrypt/i; // space-activation rethrows decrypt errors as 'Decryption failed: …'

export function buildCoordinator(ctx: CoordinatorCtx) {
  const { sm, http, quarantine, dir } = ctx;
  let coordinator: RuntimeCoordinator; // assigned below; hooks run only after construction
  // the in-memory queue length (offlineQueue.peekQueueLength), as the sync diagnostics report it
  const outboxSize = () => coordinator.getSyncDiagnostics()?.pendingCount ?? 0;

  const rebuildCtx: RebuildCtx = {
    sm,
    applyPhaseLock: ctx.applyPhaseLock,
    chains: ctx.chains,
    coordinator: { halt: (r) => coordinator.halt(r) },
    dir,
    startedAt: ctx.startedAt,
    outboxSize,
    answerInFlight: () => ctx.writesInFlight?.answerInFlight() ?? Promise.resolve(),
    waitLandedDequeues: (ms) => ctx.writesInFlight?.waitLandedDequeues(ms) ?? Promise.resolve(),
  };

  /**
   * sm.halt + coordinator.halt + halts.log. Known residue: a LocalPersistScheduler debounce timer
   * armed before the halt may still fire once (runs the no-op forceSave; the exit follows).
   */
  const haltWith = async (reason: HaltReason): Promise<void> => {
    sm.halt(reason);
    coordinator.halt(reason);
    await recordHalt(dir, reason).catch((e) =>
      log('error', 'halts.log append failed', { reason, err: e })
    );
  };
  const exit = (code: ExitCode, reason: string): void => {
    if (sm.scheduleExit(code, reason)) void (ctx.rebuild ?? defaultRebuild)(rebuildCtx);
  };
  // Transport ⇒ stop the catch-up already running on the fallback DB, then 78; server ⇒ halt.
  // The space is not ours to open (wrong spaceId, not a member, no accepted space): retrying cannot help.
  const ACCESS_DENIED = [
    ExternalKeyMismatchError,
    NoWorkspaceToActivateError,
    NoAcceptedSpacesError,
  ];
  const failBootstrap = (err: unknown): void => {
    log('error', 'bootstrap failed', { err }); // redactor keeps name + message only
    const kind = classifyFailure(err);
    if (ACCESS_DENIED.some((C) => err instanceof C)) void haltWith('access_denied');
    else if (kind === 'auth') void haltWith('auth_failed');
    else if (kind === 'transport') {
      coordinator.halt('retry_bootstrap');
      exit(78, 'retry_bootstrap');
    } else void haltWith('bootstrap_failed:download');
  };

  // A blocking nack stops the sweep and parks the process in outbox_blocked, with no halts.log entry
  const onMutationNacked = (id: string, code: string): void => {
    const w = ctx.writes;
    if (!w) return;
    const action = w.window.onNack(id, code);
    if (action === 'ignore') return;
    const target = action.kind === 'block' ? action.id : id;
    w.status.last = { id: target, code, at: new Date().toISOString() };
    if (action.kind === 'version_mismatch') return void haltWith('version_mismatch'); // entry kept, ledger queued
    if (action.kind !== 'block') return; // transient: ledger stays queued, upstream resends
    log('error', 'blocking nack: outbox blocked', { mutationId: target, code });
    w.status.divergent = true;
    coordinator.halt('nack_blocked');
    sm.set('outbox_blocked', 'nack_blocked'); // ignored if an exit is already scheduled: the restart blocks again
    void w.ledger
      .setOpState(target, { state: 'nacked' })
      .catch((e) => log('error', 'ledger nacked write failed', { mutationId: target, err: e }));
  };

  const rules = new RestoreRules({
    sm,
    applyPhaseLock: ctx.applyPhaseLock,
    quarantine,
    halts: { record: (r) => recordHalt(dir, r), count: (r, w) => countHalts(dir, r, w) },
    outboxSize,
    http,
    halt: haltWith,
    exit,
    settledAfterRestore: () => coordinator.settledAfterRestore(),
  });

  const onSpaceActivated = (o: SpaceActivationOutcome): void => {
    if (sm.haltReason !== undefined || sm.scheduled) return;
    if (lastLoaderError() !== undefined) return void haltWith('bootstrap_failed:migrations');
    if (!o.ok)
      return void haltWith(
        DECRYPT.test(String((o.error as Error)?.message))
          ? 'bootstrap_failed:decrypt'
          : 'bootstrap_failed:download'
      );
    if (o.path === 'local_after_download_failure') return failBootstrap(o.fallbackError);
    if (o.path !== 'server_snapshot' && o.path !== 'fresh')
      return void haltWith('bootstrap_failed:download');
    // synchronous from here: connect() returned before onopen, no catch-up page can land first
    let bound: number | undefined; // fresh ⇒ undefined
    if (o.path === 'server_snapshot') {
      const b = http.lastBlobBound();
      if (b.present) bound = b.value;
      else {
        const mv = http.lastDatabaseState()?.mutation_version;
        if (typeof mv !== 'number') {
          coordinator.halt('retry_bootstrap');
          return exit(78, 'unbound_blob_state_unavailable'); // GetLatestVersion failed: transport
        }
        if (mv !== 0) return void haltWith('bootstrap_failed:unbound_blob'); // number ≠ 0
        bound = 0;
      }
    }
    rules.guardWrite(quarantine.recomputeCovered(bound));
    if (bound !== undefined) rules.guardWrite(quarantine.failures.pruneUpTo(bound));
  };

  // The op registry reads getRuntime().services() (S()). Bound to the newest DB the runtime created: a
  // restore applies catch-up on it before activation reports and before the context swap.
  let currentDb: object | undefined;
  const bindRuntime = (db: object): void => {
    if (currentDb === undefined) {
      servicesFor(db); // throws now if the services cannot be built; currentDb stays unset so the next DB retries
      setRuntime({ services: () => servicesFor(currentDb ?? db), mutationsRouter: () => null }); // no undo replay here
    }
    currentDb = db;
  };

  const deps: RuntimeCoordinatorDeps = {
    spaceKeySource: { spaceId: ctx.spaceId, key: ctx.spaceKey },
    queueStorage: ctx.outbox,
    onMutationAck: ctx.onMutationAck,
    onMutationNacked,
    allowUpload: () => false,
    uploadBlob: throwingUploadBlob,
    hasLocalDatabase: async () => false,
    getToken: () => ctx.getToken(),
    checkApiHealth: () => http.checkApiHealth(),
    downloadBlob: async (spaceId) => {
      const blob = await http.downloadBlob(spaceId);
      crashAt('snapshot_download');
      return blob;
    },
    getDatabaseState: (spaceId) => http.getDatabaseState(spaceId),
    getProfile: () => http.getProfile() as Promise<{ primary_space_id?: string } | null>,
    listSpaces: () => http.listSpaces() as Promise<SpaceSummary[]>,
    createDatabase: async (data) => {
      crashAt('create_database');
      const db = await createHeadlessDatabase(data); // opts ignored: no local persistence (R-d)
      bindRuntime(db);
      return db;
    },
    migrationRunner: headlessMigrationRunner,
    executeOp: (op, payload, context) => executeMutationOp(op, payload, context),
    getUndoSpec: (op) => getUndoSpec(op),
    getInvalidatesForOp: (op) => getInvalidatesForOp(op),
    getInvalidatesForCall: (op, args) => getInvalidatesForOp(op, args),
    // as AppRuntime (app-runtime.ts recordHistory): the device-local audit log, part of the dumpDb parity
    recordHistory: (entry) => {
      try {
        servicesFor(currentDb!).mutationHistory.record({
          budgetId: entry.budgetId ?? 0,
          spaceId: entry.spaceId ?? '',
          mutationId: entry.mutationId,
          userId: entry.userId ?? null,
          op: entry.op,
          payload: entry.payload,
          origin: entry.origin,
          undoOps: entry.undoOps ?? null,
          redoOps: entry.redoOps ?? null,
        });
      } catch {
        /* as the app: history never fails a mutation */
      }
    },
    // shortcut: AppRuntime also resolves the budget from the touched entity before falling back to the
    // space's first budget; identical for a one-budget space (the headless serves one budgetId). Upgrade
    // if multi-budget spaces must keep per-budget history.
    resolveHistoryBudgetId: (c) => {
      if (isUnrecordedOp(c.op)) return null;
      const b = (c.payload as { budgetId?: unknown } | undefined)?.budgetId;
      if (typeof b === 'number') return b;
      return (
        (servicesFor(currentDb!).budgets.getAllBudgets(c.spaceId)[0]?.ID as number | undefined) ??
        null
      );
    },
    onSpaceActivated,
    skipMutationKeys: () => quarantine.skipKeys(),
    seedCatchUpFailures: () => quarantine.failures.seed(),
    onRemoteApplyFailed: (m, err, path, preceding, willQuarantine) =>
      rules.onRemoteApplyFailed(m, err, path, preceding, willQuarantine),
    onQuarantined: (m, err) => rules.onQuarantined(m, err),
    onRemoteApplySucceeded: (key) => rules.guardWrite(quarantine.failures.remove(key)),
    beforeRestore: (info) => rules.beforeRestore(info),
    onRestoreCompleted: () => rules.onRestoreCompleted(),
    reconnectionPolicy: { recentDownloadWindowMs: Number.MAX_SAFE_INTEGER },
    syncTransportPolicy: {
      getWebSocketUrl: (spaceId, token) =>
        buildWebSocketUrl(ctx.baseUrl, spaceId, token ?? '', clientSession),
      onFormatTooNew: () => void haltWith('format_too_new'),
      onUnknownOpCode: () => void haltWith('unknown_op'),
      onEncryptionKeyChanged: () => void haltWith('key_changed'),
      setPasswordChangedReason: () => void haltWith('password_changed'),
      reloadApp: () => void haltWith('password_changed'),
    },
  };
  const clientSession = randomUUID();

  coordinator = new RuntimeCoordinator(deps);
  coordinator.onSyncStatus((s) => {
    if (s.syncError?.code === 'snapshot_unavailable') void haltWith('restore_failed');
  });

  const activate = async (): Promise<void> => {
    resetLoaderError();
    try {
      await coordinator.init();
    } catch (e) {
      // activation failures were already judged in onSpaceActivated; this catches the steps before it
      if (sm.haltReason === undefined && !sm.scheduled) failBootstrap(e);
      else log('debug', 'coordinator init failed after a verdict', { err: e });
    }
  };

  // A REST op goes through the app's own pipeline, with no continuous rules
  const executeMutation = (spec: MutationSpec, onPrepared: () => void) =>
    runMutationPipeline(spec, {
      coordinator,
      services: () => servicesFor(currentDb!),
      runContinuousRules: false,
      onPrepared,
    });

  const budgetIds = (): number[] =>
    currentDb === undefined
      ? []
      : servicesFor(currentDb)
          .budgets.getAllBudgets(ctx.spaceId)
          .map((b) => b.ID as number);
  return { coordinator, activate, budgetIds, rules, deps, haltWith, exit, executeMutation };
}
