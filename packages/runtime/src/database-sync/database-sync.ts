/**
 * DatabaseSync — upload and download encrypted database snapshots.
 *
 * Refactored from SnapshotStore.
 * Upload: backup → compress → encrypt → HTTP POST
 * Download: HTTP GET → decrypt → decompress → restore
 * Does NOT run migrations — caller's job (via DatabaseLoader).
 * All deps injected, no getRuntime().
 */

import { compressAndEncryptDatabase } from '../crypto';
import { BLOB_VERSION_STORAGE_PREFIX } from '../types/storage-keys';
import { errorMessage, isDecryptionError } from '../utils/diagnostics';
import { readStoredVersion, writeStoredVersion } from '../utils/stored-version';
import { scopedLogger, type RuntimeLogFn } from '../logging';
import type { DatabaseSyncDeps, RestoreReason, WebDatabaseInstance } from '../types';
import { downloadSnapshot, type DownloadedSnapshot } from './snapshot-download';

const DEFAULT_UPLOAD_MUTATION_THRESHOLD = 20;
const DEFAULT_UPLOAD_MAX_DELAY_MS = 5 * 60 * 1000;
const DEFAULT_UNACKED_RETRY_MS = 2_000;
const DEFAULT_FAILED_UPLOAD_RETRY_MS = 30_000;

/**
 * The API could not be reached at all — a transient condition. Distinct from
 * "the server has no snapshot" (download() returning null): recovery code
 * must NOT treat an unreachable API as proof that no blob exists, or a
 * 1-second network blip permanently disables sync for the session.
 */
export class ApiUnreachableError extends Error {
  constructor(message = 'API unreachable') {
    super(message);
    this.name = 'ApiUnreachableError';
  }
}

/**
 * An upload held back on purpose (a change is still being versioned, or
 * queued mutations await their ack): not a failure, just retry shortly.
 */
export class UploadDeferredError extends Error {
  readonly deferred = true;

  constructor(message: string) {
    super(message);
    this.name = 'UploadDeferredError';
  }
}

export class DatabaseSync {
  private readonly spaceId: string;

  private readonly deps: DatabaseSyncDeps;

  private uploadInProgress = false;

  /** Running upload() calls (any caller: debounced flush, save, out-of-band). */
  private uploadsInFlight = 0;

  private uploadSettledWaiters: (() => void)[] = [];

  /** Server blob version for optimistic concurrency control */
  private blobVersion: number | undefined;

  /** Mutations accumulated since the last successful upload. */
  private pendingMutations = 0;

  private uploadTimer: ReturnType<typeof setTimeout> | null = null;

  /** Mutation-log position of the most recently downloaded blob, if bound. */
  private lastDownloadedMutationVersion: number | undefined;

  /** Operations (ops, imports) whose half-applied state must not be uploaded. */
  private activeOperations = 0;

  private idleWaiters: (() => void)[] = [];

  /** A flush that was held back by an operation; runs when the last one ends. */
  private flushAfterOperations: string | null = null;

  private readonly onHidden = () => {
    // The tab is going to the background (or away): flush pending changes
    // while the page can still complete a request. Best-effort — the
    // mutation log carries correctness either way.
    if (typeof document !== 'undefined' && document.visibilityState !== 'hidden') return;
    this.flushPendingUpload('visibility_hidden');
  };

  private readonly log: RuntimeLogFn;

  constructor(spaceId: string, deps: DatabaseSyncDeps) {
    this.log = deps.log ?? scopedLogger('DatabaseSync');
    this.spaceId = spaceId;
    this.deps = deps;
    this.blobVersion = readStoredVersion(`${BLOB_VERSION_STORAGE_PREFIX}${spaceId}`);
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.onHidden);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', this.onHidden);
    }
  }

  /** Set the blob version (e.g. from initial download in coordinator) */
  setBlobVersion(version: number): void {
    if (!Number.isFinite(version) || version <= 0) return;
    const next = Math.max(this.blobVersion ?? 0, version);
    if (next === this.blobVersion) return;
    this.blobVersion = next;
    writeStoredVersion(`${BLOB_VERSION_STORAGE_PREFIX}${this.spaceId}`, next);
  }

  getBlobVersion(): number | undefined {
    return this.blobVersion;
  }

  /**
   * True while one of this device's own snapshot uploads is running. The
   * server can announce that blob (sync_state_changed) before the upload's
   * HTTP response lands, i.e. before getBlobVersion() knows it — a caller
   * deciding whether an announced version is "ours" must wait for
   * whenUploadsSettled() first.
   */
  isUploadInFlight(): boolean {
    return this.uploadsInFlight > 0;
  }

  /** Resolves once no upload is running (immediately when none is). */
  whenUploadsSettled(): Promise<void> {
    if (this.uploadsInFlight === 0) return Promise.resolve();
    return new Promise<void>((resolve) => this.uploadSettledWaiters.push(resolve));
  }

  /**
   * Mark the start of work that writes the DB across awaits (an op running,
   * a bulk import awaiting review). Until every such operation has ended, no
   * snapshot is captured: a blob taken in the middle would publish a
   * half-applied state that the mutation log can't account for. Returns an
   * idempotent release.
   */
  beginOperation(): () => void {
    this.activeOperations += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeOperations -= 1;
      if (this.activeOperations > 0) return;
      for (const resolve of this.idleWaiters.splice(0)) resolve();
      const reason = this.flushAfterOperations;
      this.flushAfterOperations = null;
      // Next task, not now: the code that ended the operation still has to
      // record it (queue it, advance the cursor) in its own continuation.
      if (reason) {
        this.scheduleTimer(() => this.flushPendingUpload(`${reason}_after_operation`), 0);
      }
    };
  }

  isOperationInProgress(): boolean {
    return this.activeOperations > 0;
  }

  private async waitForNoOperation(): Promise<void> {
    while (this.activeOperations > 0) {
      await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
      // Let whoever ended the operation finish recording it (queue entry,
      // cursor advance) in its microtask continuation before we capture.
      await new Promise<void>((resolve) => {
        this.scheduleTimer(resolve, 0);
      });
    }
  }

  /**
   * Upload the current database to the server.
   * On version_conflict: downloads latest blob, restores, then retries once.
   *
   * `outOfBand` marks blobs whose content is NOT covered by the mutation log
   * (imports, restores, direct SQL). The server relays the flag to other
   * connected clients so they download the blob instead of just recording
   * its version — the log will never deliver this data to them.
   *
   * `failOnConflict`: throw UploadDeferredError instead of replacing a newer
   * server snapshot. For content the caller can derive again.
   */
  async upload(options?: { outOfBand?: boolean; failOnConflict?: boolean }): Promise<void> {
    this.uploadsInFlight += 1;
    try {
      await this.runUpload(options);
    } finally {
      this.uploadsInFlight -= 1;
      if (this.uploadsInFlight === 0) {
        for (const resolve of this.uploadSettledWaiters.splice(0)) resolve();
      }
    }
  }

  private async runUpload(options?: {
    outOfBand?: boolean;
    failOnConflict?: boolean;
  }): Promise<void> {
    if (this.deps.isHalted?.()) return;
    const db = this.deps.getDatabase();
    if (!db) return;
    if (!options?.outOfBand && this.deps.canUploadSnapshot && !this.deps.canUploadSnapshot()) {
      this.log('debug', 'Upload skipped: not caught up with the mutation log yet');
      return;
    }

    const apiReachable = await this.deps.checkApiHealth();
    if (!apiReachable) {
      this.log('debug', 'API unreachable: skipping upload');
      return;
    }

    const passphrase = this.deps.getPassphrase(this.spaceId);
    if (!passphrase) {
      this.log('warn', 'No passphrase available for upload');
      return;
    }

    const keyVersion = this.deps.getEncryptionKeyVersion(this.spaceId);
    await this.flushLocalPersistence();
    // Mutations that land while the upload runs are not in this blob —
    // only settle the ones captured by it.
    const pendingAtStart = this.pendingMutations;

    try {
      if (options?.outOfBand) {
        await this.uploadOutOfBandWhenSafe(db, passphrase, keyVersion);
      } else {
        await this.doUpload(db, passphrase, keyVersion, options?.outOfBand);
      }
      this.settlePending(pendingAtStart);
      return;
    } catch (error) {
      const conflict = getConflictDetails(error);
      if (!conflict.isVersionConflict) throw error;
      if (options?.failOnConflict) {
        // The caller can make its content again, so the newer server copy
        // wins. Our blob version stays: it still says what we have not seen.
        throw new UploadDeferredError('Upload not taken: the server has a newer snapshot');
      }
      if (typeof conflict.serverVersion === 'number' && conflict.serverVersion > 0) {
        this.setBlobVersion(conflict.serverVersion);
      }
      if (options?.outOfBand) {
        // Out-of-band content exists ONLY in this local DB — the normal
        // conflict recovery (restore server blob, then re-upload) would
        // destroy the import. Take the server's version and re-upload as-is;
        // any log tail we're missing arrives via catch-up and is applied on
        // top afterwards.
        this.log('warn', 'Version conflict on out-of-band upload; retrying without restore', {
          clientVersion: this.blobVersion,
          serverVersion: conflict.serverVersion,
        });
        // The server never takes a snapshot from before its own log position:
        // apply the missing changes on top of the import first.
        if (conflict.serverMutationVersion !== undefined) {
          await this.catchUpTo(conflict.serverMutationVersion);
          await this.uploadOutOfBandWhenSafe(db, passphrase, keyVersion);
        } else {
          await this.doUpload(db, passphrase, keyVersion, true);
        }
        this.settlePending(pendingAtStart);
        return;
      }
      this.log('warn', 'Version conflict, downloading latest and retrying', {
        clientVersion: this.blobVersion,
        serverVersion: conflict.serverVersion,
      });
    }

    // Conflict: download latest and restore. The onDatabaseRestored hook
    // reseeds the cursor to the restored blob's bound version and re-applies
    // queued local mutations, so cursor and DB content agree again.
    const restored = await this.downloadAndRestore();
    if (!restored) {
      this.log('warn', 'Could not download latest after version conflict');
      return;
    }

    // Re-applied queued mutations are in the DB but not yet versioned in the
    // log — uploading now would bind effects the log can't account for, and
    // a fresh device would double-apply them once they land. Defer until the
    // queue drains (throw → flushPendingUpload arms the retry).
    if (this.deps.hasUnackedMutations?.()) {
      throw new UploadDeferredError(
        'Deferred re-upload after version conflict: unacked mutations pending'
      );
    }

    // Cursor now matches content (hook), so the normal bind-from-cursor
    // upload is correct here too. The retry is NOT out-of-band even if the
    // original attempt was: the DB now holds the restored server blob plus
    // re-applied queued mutations, all of which the log covers.
    await this.doUpload(db, passphrase, keyVersion);
    this.settlePending(pendingAtStart);
  }

  /** Wait until the log is applied up to `position`; throws when it takes too long. */
  private async catchUpTo(position: number): Promise<void> {
    const deadline = Date.now() + this.getOutOfBandWaitMs();
    this.deps.requestCatchUp?.();
    while ((this.deps.getMutationCursor?.() ?? 0) < position) {
      if (Date.now() >= deadline) {
        throw new Error('Out-of-band upload not taken: this device is behind the change log');
      }
      await new Promise<void>((resolve) => {
        this.scheduleTimer(resolve, this.getOutOfBandPollMs());
      });
    }
  }

  private settlePending(uploadedCount: number): void {
    this.pendingMutations = Math.max(0, this.pendingMutations - uploadedCount);
    if (this.pendingMutations === 0) this.clearUploadTimer();
  }

  private async doUpload(
    db: WebDatabaseInstance,
    passphrase: string,
    keyVersion: number,
    outOfBand?: boolean
  ): Promise<void> {
    if (this.deps.allowUpload && !this.deps.allowUpload()) {
      this.log('debug', 'Upload skipped: gated by allowUpload');
      return;
    }
    // Never capture mid-operation (an upload's own awaits can let one start).
    // Nothing may await between this check and backup() below.
    if (this.activeOperations > 0) {
      this.log('debug', 'Upload waiting for running operations');
      await this.waitForNoOperation();
      // The op that just finished is in the DB but not yet versioned in the
      // log: binding it into this blob would make a fresh device apply it
      // twice. Defer (flushPendingUpload re-arms the retry).
      if (this.deps.hasUnackedMutations?.()) {
        throw new UploadDeferredError('Deferred upload: an operation finished during the upload');
      }
    }
    // Every upload, out-of-band ones included, binds the cursor as the log
    // position of its contents. Our own sent-but-unconfirmed mutations are in
    // the DB but not covered by the cursor yet: capturing now would mislabel
    // the snapshot and devices loading it would apply them a second time
    // (duplicate categories, a goal UNIQUE failure — 2026-11-01, where the
    // daily rate refresh's out-of-band upload ran right after onboarding).
    if (!this.isCaptureSafe()) {
      throw new UploadDeferredError('Deferred upload: sent changes not confirmed yet');
    }
    // Capture the cursor synchronously adjacent to backup() so the bound
    // mutation version matches the blob contents exactly.
    const mutationVersion = this.deps.getMutationCursor?.();
    const data: Uint8Array = await db.backup();
    const { encrypted, compressed } = await compressAndEncryptDatabase(data, passphrase);

    this.log('debug', 'Uploading database blob', {
      originalSize: data.length,
      compressedSize: compressed.length,
      encryptedSize: encrypted.length,
      blobVersion: this.blobVersion,
      keyVersion,
      mutationVersion,
    });

    const result = await this.deps.uploadBlob(
      this.spaceId,
      encrypted,
      this.blobVersion,
      keyVersion,
      mutationVersion,
      outOfBand
    );
    this.setBlobVersion(result.version);
    this.log('info', 'Upload succeeded', { blobVersion: this.blobVersion });
  }

  /**
   * Download the latest snapshot from the server.
   * Returns the decrypted data, or null if no snapshot available.
   */
  async download(): Promise<Uint8Array | null> {
    const apiReachable = await this.deps.checkApiHealth();
    if (!apiReachable) {
      this.log('debug', 'API unreachable: skipping download');
      // Throw, don't return null: null means "the server has no snapshot",
      // which catch-up recovery treats as terminal (sync disabled). An
      // unreachable API is transient and must stay retryable.
      throw new ApiUnreachableError();
    }

    const passphrase = this.deps.getPassphrase(this.spaceId);
    if (!passphrase) {
      throw new Error('No secret available to decrypt workspace snapshot');
    }

    let snapshot: DownloadedSnapshot | null;
    try {
      snapshot = await downloadSnapshot(this.deps, this.spaceId, passphrase);
    } catch (error) {
      this.log('error', 'Failed to decrypt snapshot', {
        error: errorMessage(error),
        originalError: error,
      });
      if (isDecryptionError(error)) {
        throw new Error('Decryption failed: invalid password or corrupted data', {
          cause: error,
        });
      }
      throw new Error('Failed to restore workspace snapshot from server', {
        cause: error,
      });
    }

    if (!snapshot) {
      this.log('debug', 'No snapshot available on server');
      return null;
    }

    if (snapshot.keyVersion !== undefined) {
      this.deps.setEncryptionKeyVersion(this.spaceId, snapshot.keyVersion);
    }

    // Track blob version for optimistic concurrency
    if (snapshot.blobVersion !== undefined) {
      this.setBlobVersion(snapshot.blobVersion);
    }

    this.lastDownloadedMutationVersion = snapshot.mutationVersion;

    return snapshot.decrypted;
  }

  /**
   * Mutation-log position bound to the most recently downloaded blob, or
   * undefined for legacy blobs. Callers seeding the mutation cursor after a
   * restore must prefer this over the server's *current* mutation version —
   * with debounced uploads the blob can lag the log.
   */
  getLastDownloadedMutationVersion(): number | undefined {
    return this.lastDownloadedMutationVersion;
  }

  /**
   * External code replaced the DB contents outside downloadAndRestore (e.g.
   * the password-change flow restoring a blob it downloaded itself): run the
   * same restore-invariant hook, with the bound mutation version of whatever
   * was restored.
   */
  async notifyDatabaseRestored(boundMutationVersion: number | undefined): Promise<void> {
    this.lastDownloadedMutationVersion = boundMutationVersion;
    await this.deps.onDatabaseRestored?.(boundMutationVersion);
  }

  /**
   * Download and restore directly into the current database.
   * This is the combined operation that SnapshotStore.downloadLatest() did.
   */
  async downloadAndRestore(opts?: { reason?: RestoreReason }): Promise<boolean> {
    if (this.deps.isHalted?.()) return false;
    const decrypted = await this.download();
    // halt() may land while the blob downloads or the local persist flushes.
    if (!decrypted || this.deps.isHalted?.()) return false;

    const db = this.deps.getDatabase();
    if (!db) {
      throw new Error('No database available for restore');
    }

    // Awaited only when the wiring returns a promise: no extra tick otherwise.
    const before = this.deps.beforeRestore?.({ reason: opts?.reason });
    if (before) await before;

    await this.flushLocalPersistence();
    if (this.deps.isHalted?.()) return false;
    await db.restore(decrypted);
    this.log('info', 'Database restored via restore()');

    // Restore invariant hook: the DB content just changed out from under
    // every piece of sync state derived from it. The wiring (context
    // factory) reseeds the mutation cursor to this blob's bound version,
    // clears the applied/in-flight dedup sets, and re-applies queued local
    // mutations. Skipping this after ANY restore silently loses the log
    // tail (cursor ahead of DB) or double-applies it (cursor behind).
    try {
      await this.deps.onDatabaseRestored?.(this.lastDownloadedMutationVersion);
    } catch (error) {
      this.log('warn', 'onDatabaseRestored hook failed', {
        error: errorMessage(error),
        originalError: error,
      });
    }
    return true;
  }

  private async flushLocalPersistence(): Promise<void> {
    try {
      await this.deps.flushLocalPersistence?.();
    } catch (error) {
      this.log('warn', 'Local persist flush failed', {
        error: errorMessage(error),
        originalError: error,
      });
    }
  }

  /**
   * Record a local mutation and upload on a debounced cadence: after
   * `mutationThreshold` accumulated mutations, or `maxDelayMs` after the
   * first pending one — whichever comes first. The mutation log (at-least-
   * once) owns correctness; the blob is a bootstrap accelerator, so it may
   * lag by design. Its log position travels with it (X-Mutation-Version).
   */
  scheduleUpload(): void {
    this.pendingMutations += 1;

    if (this.pendingMutations >= this.getMutationThreshold()) {
      this.flushPendingUpload('mutation_threshold');
      return;
    }

    // Arm the max-delay timer for the first pending mutation of a batch.
    if (!this.uploadTimer) {
      this.uploadTimer = this.scheduleTimer(() => {
        this.uploadTimer = null;
        this.flushPendingUpload('max_delay');
      }, this.getMaxDelayMs());
    }
  }

  /**
   * Upload now if anything is pending. Defers briefly while mutations await
   * their server ack — the cursor must match the blob contents exactly.
   */
  flushPendingUpload(reason: string): void {
    if (this.pendingMutations === 0) return;
    if (this.uploadInProgress) return;

    if (this.activeOperations > 0) {
      // Retried by the release of the last running operation.
      this.log('debug', 'Upload deferred: operation in progress', { reason });
      this.clearUploadTimer();
      this.flushAfterOperations = reason;
      return;
    }

    if (
      this.deps.hasUnackedMutations?.() ||
      (this.deps.canUploadSnapshot && !this.deps.canUploadSnapshot())
    ) {
      this.log('debug', 'Upload deferred: unacked mutations or catch-up pending', {
        reason,
      });
      this.clearUploadTimer();
      this.uploadTimer = this.scheduleTimer(() => {
        this.uploadTimer = null;
        this.flushPendingUpload(`${reason}_retry`);
      }, this.getUnackedRetryMs());
      return;
    }

    this.log('debug', 'Uploading pending changes', {
      reason,
      pendingMutations: this.pendingMutations,
    });
    this.uploadInProgress = true;
    this.upload()
      .catch((error) => {
        // The mutation log owns correctness, but a silently stale blob
        // degrades every fresh-device bootstrap — log loudly and re-arm a
        // retry instead of waiting for the next mutation to trigger one.
        this.clearUploadTimer();
        if (error instanceof UploadDeferredError) {
          // Held back on purpose (see UploadDeferredError): retry quietly.
          this.log('debug', 'Upload deferred; retry armed', {
            reason,
            error: errorMessage(error),
          });
          this.uploadTimer = this.scheduleTimer(() => {
            this.uploadTimer = null;
            this.flushPendingUpload(`${reason}_retry`);
          }, this.getUnackedRetryMs());
          return;
        }
        this.log('warn', 'Blob upload failed; retry armed', {
          reason,
          error: errorMessage(error),
          originalError: error,
        });
        this.uploadTimer = this.scheduleTimer(() => {
          this.uploadTimer = null;
          this.flushPendingUpload('failed_upload_retry');
        }, this.getFailedUploadRetryMs());
      })
      .finally(() => {
        this.uploadInProgress = false;
      });
  }

  destroy(): void {
    this.clearUploadTimer();
    this.flushAfterOperations = null;
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.onHidden);
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', this.onHidden);
    }
  }

  /**
   * No sent-but-unconfirmed mutation, the cursor covers our own acks, and the
   * log is not being replayed or recovered right now.
   */
  private isCaptureSafe(): boolean {
    if (this.deps.hasUnackedMutations?.()) return false;
    if (this.deps.isCursorBehindAcks?.()) return false;
    if (this.deps.isReplayingLog?.()) return false;
    return true;
  }

  /**
   * Out-of-band content (an import, a restore, a rate refresh) exists only in
   * this DB, so it must be uploaded — but only once our own in-flight
   * mutations are confirmed, or the snapshot's log position is wrong. Waits
   * for that (normally milliseconds), then gives up rather than mislabel.
   */
  private async uploadOutOfBandWhenSafe(
    db: WebDatabaseInstance,
    passphrase: string,
    keyVersion: number
  ): Promise<void> {
    const deadline = Date.now() + this.getOutOfBandWaitMs();
    for (;;) {
      if (this.isCaptureSafe()) {
        try {
          await this.doUpload(db, passphrase, keyVersion, true);
          return;
        } catch (error) {
          if (!(error instanceof UploadDeferredError)) throw error;
        }
      }
      if (Date.now() >= deadline) {
        throw new Error('Out-of-band upload not taken: sent changes were not confirmed in time');
      }
      await new Promise<void>((resolve) => {
        this.scheduleTimer(resolve, this.getOutOfBandPollMs());
      });
    }
  }

  private getOutOfBandWaitMs(): number {
    return this.deps.uploadPolicy?.outOfBandWaitMs ?? 30_000;
  }

  private getOutOfBandPollMs(): number {
    return this.deps.uploadPolicy?.outOfBandPollMs ?? 250;
  }

  // ---- Debounce internals ----

  private clearUploadTimer(): void {
    if (!this.uploadTimer) return;
    (this.deps.clearTimeout ?? clearTimeout)(this.uploadTimer);
    this.uploadTimer = null;
  }

  private scheduleTimer(callback: () => void, ms: number): ReturnType<typeof setTimeout> {
    return (this.deps.setTimeout ?? setTimeout)(callback, ms);
  }

  private getMutationThreshold(): number {
    return this.deps.uploadPolicy?.mutationThreshold ?? DEFAULT_UPLOAD_MUTATION_THRESHOLD;
  }

  private getMaxDelayMs(): number {
    return this.deps.uploadPolicy?.maxDelayMs ?? DEFAULT_UPLOAD_MAX_DELAY_MS;
  }

  private getUnackedRetryMs(): number {
    return this.deps.uploadPolicy?.unackedRetryMs ?? DEFAULT_UNACKED_RETRY_MS;
  }

  private getFailedUploadRetryMs(): number {
    return this.deps.uploadPolicy?.failedUploadRetryMs ?? DEFAULT_FAILED_UPLOAD_RETRY_MS;
  }
}

/**
 * Extract conflict details from API errors.
 * Version conflicts are HTTP 409 with payload { error: "version_conflict", server_version }.
 */
function getConflictDetails(error: unknown): {
  isVersionConflict: boolean;
  serverVersion?: number;
  /** Set when the snapshot was refused for being behind this log position. */
  serverMutationVersion?: number;
} {
  if (!error || typeof error !== 'object') return { isVersionConflict: false };

  const status =
    'status' in error && typeof (error as { status?: unknown }).status === 'number'
      ? (error as { status: number }).status
      : undefined;

  const responseDetails =
    'response' in error ? parseConflictPayload((error as { response?: unknown }).response) : {};
  const messageDetails =
    'message' in error ? parseConflictPayload((error as { message?: unknown }).message) : {};

  const errorCode = responseDetails.errorCode ?? messageDetails.errorCode;
  const serverVersion = responseDetails.serverVersion ?? messageDetails.serverVersion;

  if (errorCode) {
    // mutation_version_regression: the server holds a snapshot bound to a
    // later log position than ours; recover the same way (download, restore).
    return {
      isVersionConflict:
        errorCode === 'version_conflict' || errorCode === 'mutation_version_regression',
      serverVersion,
      serverMutationVersion:
        errorCode === 'mutation_version_regression'
          ? (responseDetails.serverMutationVersion ?? messageDetails.serverMutationVersion)
          : undefined,
    };
  }

  if (status === 409) {
    // Backward-compat fallback for callers that only provide HTTP status.
    return { isVersionConflict: true, serverVersion };
  }

  return { isVersionConflict: false, serverVersion };
}

function parseConflictPayload(payload: unknown): {
  errorCode?: string;
  serverVersion?: number;
  serverMutationVersion?: number;
} {
  if (typeof payload === 'string') {
    const raw = payload.trim();
    if (!raw) return {};
    try {
      return parseConflictPayload(JSON.parse(raw));
    } catch {
      if (raw.includes('version_conflict')) return { errorCode: 'version_conflict' };
      if (raw.includes('encryption_key_outdated')) return { errorCode: 'encryption_key_outdated' };
      return {};
    }
  }

  if (!payload || typeof payload !== 'object') return {};

  const record = payload as Record<string, unknown>;
  const finite = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;

  return {
    errorCode: typeof record.error === 'string' ? record.error : undefined,
    serverVersion: finite(record.server_version),
    serverMutationVersion: finite(record.server_mutation_version),
  };
}
