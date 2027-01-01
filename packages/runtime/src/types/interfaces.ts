/**
 * Core runtime interfaces — dependency injection contracts.
 */

import type { RuntimeLogFn } from '../logging';

/**
 * Minimal database adapter interface.
 * Matches @budgero/core DatabaseAdapter surface used by runtime.
 */
export interface DatabaseAdapter {
  exec(sql: string): void;
  backup(): Promise<Uint8Array>;
  restore(data: Uint8Array): Promise<void>;
  /** Restore a backup blob and run pending migrations before persisting. */
  restoreAndMigrate?(data: Uint8Array): Promise<void>;
  close?(): void;
}

/**
 * Extended database adapter with web-specific methods.
 */
export interface WebDatabaseInstance extends DatabaseAdapter {
  /** Save database to OPFS (Origin Private File System) */
  saveToOPFSPublic?: () => Promise<void>;
  /** Force save to persistence layer */
  forceSave?: () => Promise<void>;
  /** Swap the at-rest encryption cipher for subsequent OPFS persists. */
  updateLocalPersistenceCipher?: (cipher: {
    encrypt(data: Uint8Array): Promise<Uint8Array>;
    decrypt(data: Uint8Array): Promise<{ decrypted: Uint8Array; wasEncrypted: boolean }>;
  }) => void;
}

/**
 * Encryption service for mutation payloads.
 * Used for encrypting/decrypting data sent over WebSocket.
 */
export interface RuntimeEncryption {
  encryptMutation(payload: { op: string; args: Record<string, unknown> }): Promise<string>;
  decryptMutation(encryptedPayload: string): Promise<{ op: string; args: Record<string, unknown> }>;
}

/**
 * Connectivity state snapshot.
 */
export interface ConnectivityState {
  clerkToken: boolean;
  apiReachable: boolean;
  wsConnected: boolean;
  overall: boolean;
  lastChecked: number;
  selfHostable: boolean;
}

/**
 * Workspace (budget space) summary from server API.
 */
export interface SpaceSummary {
  space_id: string;
  display_name: string;
  owner_user_id: string;
  role: string;
  invitation_status: string;
  encrypted_space_key: string;
  is_accessible?: boolean;
  access_reason?: 'active' | 'owned_subscription_required' | 'shared_owner_inactive';
  created_at: string;
}

/** @deprecated Use {@link SpaceSummary} instead. */
export type BudgetSpaceSummary = SpaceSummary;

/**
 * Mutation payload for offline queue and sync.
 */
export interface MutationPayload {
  id: string;
  baseVersion: number;
  /** Data-format version of args (see sync-format.ts); absent = legacy decimal format. */
  v?: number;
  op: string;
  args: Record<string, unknown>;
  timestamp: Date;
  spaceId: string;
}

/**
 * Mutation specification for executor.
 */
export interface MutationSpec {
  op: string;
  payload: Record<string, unknown>;
  invalidates?: string[][];
  /**
   * Remote/replay id — setting this marks the mutation as a RECEIVER apply
   * (no undo, no queue/broadcast). For a LOCAL mutation that needs a stable
   * id across retries, use idempotencyKey instead.
   */
  mutationId?: string;
  /**
   * Stable id for a locally-originated mutation (at-least-once producers
   * like the push-API queue). Unlike mutationId it keeps full mutator
   * semantics: undo capture, durable queueing, broadcast.
   */
  idempotencyKey?: string;
  spaceId?: string;
  meta?: {
    skipUndo?: boolean;
    /** Opt out of the executor's op-driven query invalidation (rare). */
    skipInvalidate?: boolean;
    label?: string;
    forceInvalidate?: boolean;
    origin?: 'local' | 'remote';
    /**
     * App-level: the caller runs continuous rules itself, once over a batch of
     * created transactions (AppRuntime.runContinuousRules). The runtime ignores it.
     */
    deferContinuousRules?: boolean;
    /**
     * App-level: with skipInvalidate, the continuous rules this mutation
     * triggers don't refresh queries either; the caller refreshes once after
     * its whole batch. The runtime ignores it.
     */
    deferRuleInvalidation?: boolean;
    /**
     * Set by undo/redo replays (UndoStore, Audit Log). The executor records no
     * history row for a replay: the replayed entry is marked undone/redone
     * instead. The app also skips continuous rules on undo replays.
     */
    replay?: 'undo' | 'redo';
    /**
     * App-level analytics context (where a transaction came from, what
     * started a rule run). The runtime ignores it.
     */
    analytics?: string;
  };
}

/**
 * Mutation execution result.
 */
export interface MutationResult<T = unknown> {
  result: T;
  synced: boolean;
  queued: boolean;
}

/**
 * SyncTransport dependency injection interface.
 */
export interface SyncTransportDeps {
  getToken(): Promise<string | null>;
  encryptPayload(payload: { v: number; op: string; args: unknown }): Promise<string>;
  decryptPayload(encrypted: string): Promise<{ v?: number; op: string; args: unknown }>;
  onRemoteMutation(op: string, args: Record<string, unknown>, id: string): Promise<void>;
  /**
   * Start applying a batch of remote mutations (a catch-up page): UI query
   * invalidations are collected and run once when the returned function is
   * called, instead of after every mutation.
   */
  beginRemoteBatch?(): () => Promise<void>;
  /**
   * The server acknowledged a mutation we sent. At-least-once delivery:
   * a mutation stays in the offline queue until this fires for its ID.
   */
  onMutationAck?(mutationId: string, version: number): void | Promise<void>;
  /** The server refused a mutation; `code` is already normalised. Fire-and-forget. */
  onMutationNacked?(mutationId: string, code: string): void;
  /** True once the owning coordinator halted: connect() is a no-op, so no context reconnects. */
  isHalted?(): boolean;
  /** Keys (`id` or `version:<n>`) to skip before decode; the cursor advances past them. */
  skipMutationKeys?(): ReadonlySet<string>;
  /**
   * Awaited before any cursor move; `willQuarantine` is the transport's own verdict.
   * If this hook throws, the mutation is neither recorded nor retried via
   * fallback and the cursor does not move past it; a catch-up page is
   * abandoned. The receive queue swallows the error, so later messages keep
   * flowing: the caller is expected to halt.
   */
  onRemoteApplyFailed?(
    mutation: { id?: string; version?: number; op?: string },
    error: unknown,
    path: 'live' | 'catch_up',
    precedingVersion: number,
    willQuarantine: boolean
  ): Promise<void> | void;
  /** A remote mutation was quarantined (cursor already advanced). Fire-and-forget. */
  onQuarantined?(mutation: { id?: string; version?: number }, error: unknown): void;
  /** A remote mutation applied; `key` is its failure-map key. */
  onRemoteApplySucceeded?(key: string): void;
  /** Read once at construction to seed the apply-failure map (copied). */
  seedCatchUpFailures?(): Map<string, { version: number; precedingVersion: number }>;
  /** Persist local DB snapshot before advancing durable mutation cursor. */
  persistLocalDatabase?(): Promise<boolean>;
  /**
   * Debounced variant. When provided, cursor advances persist through it
   * without blocking message handling; the durable cursor is written once
   * the covering persist lands.
   */
  persistLocalDatabaseSoon?(): Promise<boolean>;
  onConnectionChange(connected: boolean): void;
  onSyncStateChanged?(spaceId: string, version: number, outOfBand?: boolean): void;
  onCatchUpUnsafe?(details: {
    reason: string;
    sinceVersion: number;
    localVersion: number;
    spaceId: string;
  }): Promise<{ mutationVersion?: number; blobVersion?: number } | void>;
  getWebSocketUrl?(spaceId: string, token: string | null): string;
  subscribeNetworkStatus?(handlers: { online: () => void; offline: () => void }): () => void;
  getReconnectDelayMs?(attempt: number): number;
  /**
   * Is the HTTP API reachable? Used after a failed handshake to tell a server
   * that is down (retry fast) from one refusing our session (back off).
   */
  checkApiHealth?(): Promise<boolean>;
  onEncryptionKeyChanged?(spaceId: string, version: number): void;
  /** A payload arrived in a format newer than this build understands — prompt for update. */
  onFormatTooNew?(spaceId: string, receivedVersion: number): void;
  /** A synced mutation names an op code this build doesn't have — prompt for update. */
  onUnknownOpCode?(spaceId: string, op: string): void;
  setPasswordChangedReason?(): void;
  reloadApp?(): void;
  log?: RuntimeLogFn;
}

/**
 * ConnectivityMonitor dependency injection interface.
 */
export interface ConnectivityMonitorDeps {
  getToken(): Promise<string | null>;
  checkApiHealth(): Promise<boolean>;
  getWebSocketConnected?(): boolean;
  isSelfHostable?: boolean;
}

/** Why downloadAndRestore runs, as passed to `beforeRestore`. */
export type RestoreReason = 'catchup_unsafe' | 'out_of_band';

/**
 * DatabaseSync dependency injection interface.
 */
export interface DatabaseSyncDeps {
  /** Component logger; the app routes it into error reports. */
  log?: RuntimeLogFn;
  getDatabase(): WebDatabaseInstance | null;
  getPassphrase(spaceId: string): string | null;
  getEncryptionKeyVersion(spaceId: string): number;
  setEncryptionKeyVersion(spaceId: string, version: number): void;
  uploadBlob(
    spaceId: string,
    data: Uint8Array,
    version: number | undefined,
    keyVersion: number,
    mutationVersion?: number,
    outOfBand?: boolean
  ): Promise<{ version: number }>;
  downloadBlob(spaceId: string): Promise<{ data: Uint8Array; headers: Headers } | null>;
  checkApiHealth(): Promise<boolean>;
  /** Current mutation-log cursor; bound to each uploaded blob. */
  getMutationCursor?(): number;
  /** Start fetching the log changes after the cursor, if connected. */
  requestCatchUp?(): void;
  /**
   * True while locally-applied mutations await their server ack. Uploads are
   * deferred then: the cursor wouldn't match the blob's contents, and a
   * mismatch means skipped or double-applied mutations on fresh devices.
   */
  /** Our own mutation was acked past the cursor (a gap is being caught up). */
  isCursorBehindAcks?(): boolean;
  /**
   * A catch-up replay or its snapshot recovery is running. Out-of-band
   * uploads (rate refresh at startup) used to capture the DB right then: a
   * DB the replay had just found inconsistent (remote edit of a row it does
   * not have) was published as an out-of-band snapshot that every other
   * device then had to download, racing the restore that was replacing it.
   */
  isReplayingLog?(): boolean;
  hasUnackedMutations?(): boolean;
  /**
   * False until this device has caught up with the server's mutation log for
   * the current activation. A snapshot uploaded before that (e.g. right after a
   * local reset) is bound to an older log position and would replace a
   * complete budget with a partial one.
   */
  canUploadSnapshot?(): boolean;
  /** Upload gate: false ⇒ no snapshot is captured or uploaded. */
  allowUpload?(): boolean;
  /** True once the runtime was halted: uploads and restores become no-ops. */
  isHalted?(): boolean;
  /**
   * Awaited after download() returned a snapshot, right before db.restore().
   * `reason` comes from the downloadAndRestore caller (undefined for others).
   */
  beforeRestore?(info: { reason?: RestoreReason }): Promise<void> | void;
  /**
   * Run a pending debounced local persist (and wait for in-flight ones)
   * before a snapshot upload or restore, so the local file never lags the
   * server blob and an old write can't land after the restored DB's.
   */
  flushLocalPersistence?(): Promise<unknown>;
  /**
   * Fired after every successful downloadAndRestore, with the mutation-log
   * version bound to the restored blob (undefined for legacy blobs). The
   * wiring must restore the sync invariants the new DB content invalidated:
   * reseed the cursor, clear applied/in-flight dedup, re-apply queued local
   * mutations.
   */
  onDatabaseRestored?(boundMutationVersion: number | undefined): Promise<void> | void;
  /** Debounce policy for steady-state uploads (tests override). */
  uploadPolicy?: {
    /** Upload once this many mutations accumulated. Default 20. */
    mutationThreshold?: number;
    /** Upload at latest this long after the first pending mutation. Default 5 min. */
    maxDelayMs?: number;
    /** Retry delay when an upload is deferred on unacked mutations. Default 2 s. */
    unackedRetryMs?: number;
    /** Retry delay after a failed upload. Default 30 s. */
    failedUploadRetryMs?: number;
    /** How long an out-of-band upload waits for our sent changes to be confirmed. Default 30 s. */
    outOfBandWaitMs?: number;
    /** Poll interval while it waits. Default 250 ms. */
    outOfBandPollMs?: number;
  };
  setTimeout?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout?: (timer: ReturnType<typeof setTimeout>) => void;
}

/**
 * MutationExecutor dependency injection interface.
 */
export interface MutationExecutorDeps {
  executeOp(
    op: string,
    payload: Record<string, unknown>,
    context: MutationExecutionContext
  ): Promise<unknown>;
  getUndoSpec(op: string): UndoSpec | undefined;
  getInvalidatesForOp(op: string): string[][] | undefined;
  /**
   * Invalidation set for one call (the op payload as `args`), for ops whose set
   * depends on their arguments. Falls back to `getInvalidatesForOp` when absent
   * or when it returns undefined.
   */
  getInvalidatesForCall?(op: string, args: Record<string, unknown>): string[][] | undefined;
  getQueryClient(): QueryClientLike | undefined;
  pushUndo(entry: UndoEntry): void;
  recordHistory(entry: HistoryEntry): void;
  resolveHistoryBudgetId?(context: MutationBudgetResolutionContext): number | null | undefined;
  getActiveSpaceId(): string | null;
  getSpaceRole(spaceId: string): string | null;
  onAnalyticsEvent?(op: string): void;
  /**
   * The op's effect just landed in the DB (before invalidation, history and
   * queueing). Used to record the applied id for dedup at the same moment, so
   * a local persist taken after this point carries both.
   */
  onOpApplied?(mutationId: string): void;
}

/** Execution metadata available to domain op-code handlers. */
export interface MutationExecutionContext {
  mutationId: string;
  isReceiver: boolean;
}

/**
 * QueryClient-like interface (minimal surface of TanStack QueryClient).
 */
interface QueryPredicateFilter {
  predicate?: (query: { queryKey: readonly unknown[] }) => boolean;
}

export interface QueryClientLike {
  invalidateQueries(options?: {
    queryKey?: string[];
    predicate?: (q: { queryKey: unknown[] }) => boolean;
  }): Promise<void>;
  cancelQueries?(filters?: QueryPredicateFilter): void;
  removeQueries?(filters?: QueryPredicateFilter): void;
  clear?(): void;
}

/**
 * Undo specification from op-code registry.
 */
export interface UndoSpec {
  capture?(payload: Record<string, unknown>): Promise<unknown>;
  build?(
    payload: Record<string, unknown>,
    result: unknown,
    beforeState: unknown
  ): { op: string; args: Record<string, unknown> }[] | null;
  /** Redo ops; defaults to re-running the original op with its payload. */
  buildRedo?(
    payload: Record<string, unknown>,
    result: unknown,
    beforeState: unknown
  ): { op: string; args: Record<string, unknown> }[] | null;
}

/**
 * Undo entry for the undo store.
 */
export interface UndoEntry {
  id: string;
  label?: string;
  undo: { op: string; args: Record<string, unknown> }[];
  redo: { op: string; args: Record<string, unknown> }[];
  ts: number;
}

/**
 * Mutation history entry.
 */
export interface HistoryEntry {
  budgetId: number;
  spaceId: string;
  mutationId: string;
  userId: string | null;
  op: string;
  payload: Record<string, unknown>;
  origin: 'local' | 'remote';
  undoOps: { op: string; args: Record<string, unknown> }[] | null;
  redoOps: { op: string; args: Record<string, unknown> }[] | null;
  status?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface MutationBudgetResolutionContext {
  op: string;
  payload: Record<string, unknown>;
  result: unknown;
  beforeState: unknown;
  undoOps: { op: string; args: Record<string, unknown> }[] | null;
  redoOps: { op: string; args: Record<string, unknown> }[] | null;
  spaceId: string;
  isReceiver: boolean;
}

/**
 * RuntimeCoordinator states.
 */
export type RuntimeState =
  | 'Idle'
  | 'Initializing'
  | 'Ready'
  | 'SwitchingSpace'
  | 'Reconnecting'
  | 'Degraded'
  | 'Error'
  | 'Destroyed';

/**
 * Budget ID extraction from mutation payload.
 */
export interface PayloadWithBudgetId {
  budgetId?: number;
  budget_id?: number;
  BudgetID?: number;
}

export function extractBudgetId(payload: Record<string, unknown>): number | null {
  const p = payload as PayloadWithBudgetId;
  const id = p.budgetId ?? p.budget_id ?? p.BudgetID;
  if (typeof id === 'number' && Number.isFinite(id) && id > 0) {
    return id;
  }
  return null;
}

/**
 * User ID extraction from mutation spec.
 */
export interface SpecWithUserId {
  userId?: string | null;
}
