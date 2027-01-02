import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiUnreachableError, DatabaseSync, UploadDeferredError } from './database-sync';
import * as crypto from '../crypto';

function createDeps() {
  const db = {
    backup: vi.fn(async () => new Uint8Array([1, 2, 3])),
    restore: vi.fn(async () => undefined),
  };

  const deps = {
    getDatabase: vi.fn(() => db),
    checkApiHealth: vi.fn(async () => true),
    getPassphrase: vi.fn(() => 'secret'),
    getEncryptionKeyVersion: vi.fn(() => 2),
    setEncryptionKeyVersion: vi.fn(),
    getMutationCursor: vi.fn(() => 42),
    hasUnackedMutations: vi.fn(() => false),
    onDatabaseRestored: vi.fn(async () => undefined),
    uploadBlob: vi.fn(async () => ({ version: 11 })),
    downloadBlob: vi.fn(async () => ({
      data: new Uint8Array([9, 9]),
      headers: new Headers({
        'X-Encryption-Key-Version': '3',
        'X-Database-Version': '12',
        'X-Mutation-Version': '34',
      }),
    })),
  };

  return { db, deps };
}

describe('DatabaseSync', () => {
  afterEach(() => {
    try {
      localStorage.clear();
    } catch {
      /* no-op */
    }
  });

  it('uploads snapshot and tracks blob version', async () => {
    const { deps } = createDeps();
    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });

    const sync = new DatabaseSync('s1', deps as never);
    sync.setBlobVersion(5);
    await sync.upload();

    // The current mutation cursor rides along, binding the blob to its
    // position in the mutation log.
    expect(deps.uploadBlob).toHaveBeenCalledWith('s1', new Uint8Array([7]), 5, 2, 42, undefined);
    expect(sync.getBlobVersion()).toBe(11);
  });

  it('reports an upload in flight until it settles, with the new version recorded', async () => {
    const { deps } = createDeps();
    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });
    let respond!: (value: { version: number }) => void;
    deps.uploadBlob.mockImplementationOnce(
      () => new Promise<{ version: number }>((resolve) => (respond = resolve))
    );

    const sync = new DatabaseSync('s1', deps as never);
    sync.setBlobVersion(5);
    expect(sync.isUploadInFlight()).toBe(false);
    await sync.whenUploadsSettled(); // resolves at once when idle

    const uploading = sync.upload({ outOfBand: true });
    expect(sync.isUploadInFlight()).toBe(true);
    let versionWhenSettled: number | undefined;
    const settled = sync.whenUploadsSettled().then(() => {
      versionWhenSettled = sync.getBlobVersion();
    });
    await vi.waitFor(() => expect(deps.uploadBlob).toHaveBeenCalled());
    expect(versionWhenSettled).toBeUndefined();

    respond({ version: 6 });
    await uploading;
    await settled;
    expect(versionWhenSettled).toBe(6);
    expect(sync.isUploadInFlight()).toBe(false);

    // A failed upload settles too.
    deps.uploadBlob.mockRejectedValueOnce(new Error('boom'));
    const failing = sync.upload();
    expect(sync.isUploadInFlight()).toBe(true);
    await expect(failing).rejects.toThrow('boom');
    expect(sync.isUploadInFlight()).toBe(false);
  });

  it('skips upload when api/passphrase/db missing', async () => {
    const { deps } = createDeps();
    deps.checkApiHealth.mockResolvedValue(false);
    const sync = new DatabaseSync('s1', deps as never);

    await sync.upload();
    expect(deps.uploadBlob).not.toHaveBeenCalled();

    deps.checkApiHealth.mockResolvedValue(true);
    deps.getPassphrase.mockReturnValue(null);
    await sync.upload();
    expect(deps.uploadBlob).not.toHaveBeenCalled();

    deps.getDatabase.mockReturnValue(null);
    await sync.upload();
    expect(deps.uploadBlob).not.toHaveBeenCalled();
  });

  it('retries upload on version conflict after restore', async () => {
    const { db, deps } = createDeps();
    const sync = new DatabaseSync('s1', deps as never);

    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });
    vi.spyOn(crypto, 'decryptAndDecompressDatabase').mockResolvedValue({
      decrypted: new Uint8Array([1, 1, 1]),
    });

    deps.uploadBlob
      .mockRejectedValueOnce({ status: 409, response: 'version_conflict' })
      .mockResolvedValueOnce({ version: 22 });

    await sync.upload();

    expect(deps.downloadBlob).toHaveBeenCalled();
    expect(db.restore).toHaveBeenCalledWith(new Uint8Array([1, 1, 1]));
    // The restore hook fires with the downloaded blob's bound version (34)
    // so the wiring reseeds the cursor and re-applies queued mutations.
    expect(deps.onDatabaseRestored).toHaveBeenCalledWith(34);
    expect(deps.uploadBlob).toHaveBeenCalledTimes(2);
    // Both attempts bind from the live cursor: after the restore the hook
    // has made cursor and DB content agree, so bind-from-cursor stays
    // correct on the retry too (the mock cursor is fixed at 42).
    expect(deps.uploadBlob).toHaveBeenNthCalledWith(
      1,
      's1',
      new Uint8Array([7]),
      undefined,
      2,
      42,
      undefined
    );
    expect(deps.uploadBlob).toHaveBeenNthCalledWith(
      2,
      's1',
      new Uint8Array([7]),
      12,
      2,
      42,
      undefined
    );
    expect(sync.getBlobVersion()).toBe(22);
  });

  it('does not upload a snapshot before this device has caught up with the log', async () => {
    const { deps } = createDeps();
    const canUploadSnapshot = vi.fn(() => false);
    const sync = new DatabaseSync('s1', { ...deps, canUploadSnapshot } as never);
    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });

    // Right after a local reset the DB holds a handful of replayed mutations;
    // uploading it would replace the full snapshot on the server (2026-10-31).
    await sync.upload();
    expect(deps.uploadBlob).not.toHaveBeenCalled();

    // Out-of-band content (import, restore) is the exception: it is the truth.
    await sync.upload({ outOfBand: true });
    expect(deps.uploadBlob).toHaveBeenCalledTimes(1);

    canUploadSnapshot.mockReturnValue(true);
    await sync.upload();
    expect(deps.uploadBlob).toHaveBeenCalledTimes(2);
  });

  it('treats a mutation_version_regression refusal like a version conflict: restore, then retry', async () => {
    const { db, deps } = createDeps();
    const sync = new DatabaseSync('s1', deps as never);
    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });
    vi.spyOn(crypto, 'decryptAndDecompressDatabase').mockResolvedValue({
      decrypted: new Uint8Array([1, 1, 1]),
    });
    deps.uploadBlob
      .mockRejectedValueOnce({
        status: 409,
        response: JSON.stringify({
          error: 'mutation_version_regression',
          server_version: 112,
          server_mutation_version: 19369,
          client_mutation_version: 25,
        }),
      })
      .mockResolvedValueOnce({ version: 113 });

    await sync.upload();

    expect(deps.downloadBlob).toHaveBeenCalled();
    expect(db.restore).toHaveBeenCalledWith(new Uint8Array([1, 1, 1]));
    expect(deps.uploadBlob).toHaveBeenCalledTimes(2);
    expect(sync.getBlobVersion()).toBe(113);
  });

  it('threads the outOfBand flag through to uploadBlob', async () => {
    const { deps } = createDeps();
    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });

    const sync = new DatabaseSync('s1', deps as never);
    sync.setBlobVersion(5);
    await sync.upload({ outOfBand: true });

    expect(deps.uploadBlob).toHaveBeenCalledWith('s1', new Uint8Array([7]), 5, 2, 42, true);
  });

  it('retries an out-of-band upload after a version conflict WITHOUT restoring', async () => {
    // The imported/restored content exists only in this local DB — the
    // normal conflict recovery (restore server blob, re-upload) would
    // destroy it. OOB conflicts must adopt the server version and re-upload
    // the local DB as-is.
    const { db, deps } = createDeps();
    const sync = new DatabaseSync('s1', deps as never);
    sync.setBlobVersion(5);

    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });

    deps.uploadBlob
      .mockRejectedValueOnce({
        status: 409,
        response: JSON.stringify({ error: 'version_conflict', server_version: 12 }),
      })
      .mockResolvedValueOnce({ version: 13 });

    await sync.upload({ outOfBand: true });

    expect(deps.downloadBlob).not.toHaveBeenCalled();
    expect(db.restore).not.toHaveBeenCalled();
    expect(deps.uploadBlob).toHaveBeenNthCalledWith(1, 's1', new Uint8Array([7]), 5, 2, 42, true);
    expect(deps.uploadBlob).toHaveBeenNthCalledWith(2, 's1', new Uint8Array([7]), 12, 2, 42, true);
    expect(sync.getBlobVersion()).toBe(13);
  });

  it('applies missing changes before an import from a device that is behind', async () => {
    const { db, deps } = createDeps();
    let cursor = 37;
    const requestCatchUp = vi.fn(() => {
      setTimeout(() => (cursor = 42), 5);
    });
    const sync = new DatabaseSync('s1', {
      ...deps,
      getMutationCursor: () => cursor,
      requestCatchUp,
      uploadPolicy: { outOfBandPollMs: 1, outOfBandWaitMs: 1_000 },
    } as never);
    sync.setBlobVersion(5);
    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });
    const refusal = {
      status: 409,
      response: JSON.stringify({
        error: 'mutation_version_regression',
        server_version: 12,
        server_mutation_version: 40,
      }),
    };
    deps.uploadBlob.mockRejectedValueOnce(refusal).mockResolvedValueOnce({ version: 13 });

    await sync.upload({ outOfBand: true });

    expect(requestCatchUp).toHaveBeenCalledTimes(1);
    expect(db.restore).not.toHaveBeenCalled(); // the import is still there
    expect(deps.uploadBlob).toHaveBeenCalledTimes(2);
    expect(deps.uploadBlob.mock.calls[1].slice(2)).toEqual([12, 2, 42, true]);
  });

  it('never sends an older import again when the missing changes do not arrive', async () => {
    const { deps } = createDeps();
    const sync = new DatabaseSync('s1', {
      ...deps,
      getMutationCursor: () => 37,
      uploadPolicy: { outOfBandPollMs: 1, outOfBandWaitMs: 10 },
    } as never);
    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });
    deps.uploadBlob.mockRejectedValueOnce({
      status: 409,
      response: {
        error: 'mutation_version_regression',
        server_version: 12,
        server_mutation_version: 40,
      },
    });
    await expect(sync.upload({ outOfBand: true })).rejects.toThrow(/behind the change log/);
    expect(deps.uploadBlob).toHaveBeenCalledTimes(1);
  });

  it('does not replace a newer snapshot when the content can be derived again', async () => {
    const { deps } = createDeps();
    const sync = new DatabaseSync('s1', deps as never);
    sync.setBlobVersion(5);
    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });
    deps.uploadBlob.mockRejectedValueOnce({
      status: 409,
      response: JSON.stringify({ error: 'version_conflict', server_version: 12 }),
    });

    await expect(sync.upload({ outOfBand: true, failOnConflict: true })).rejects.toBeInstanceOf(
      UploadDeferredError
    );
    expect(deps.uploadBlob).toHaveBeenCalledTimes(1);
    // Still the version this device has seen, so the newer one is downloaded.
    expect(sync.getBlobVersion()).toBe(5);
  });

  it('defers the conflict-retry upload while unacked mutations are pending', async () => {
    const { db, deps } = createDeps();
    // The first capture is clean; the restore after the conflict re-applies
    // queued mutations, which are then unacked.
    const sync = new DatabaseSync('s1', deps as never);

    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });
    vi.spyOn(crypto, 'decryptAndDecompressDatabase').mockResolvedValue({
      decrypted: new Uint8Array([1, 1, 1]),
    });

    deps.uploadBlob.mockImplementationOnce(async () => {
      deps.hasUnackedMutations.mockReturnValue(true);
      throw { status: 409, response: 'version_conflict' };
    });

    // Re-applied queued mutations are in the DB but not yet in the log —
    // uploading now would bind effects the log can't account for.
    await expect(sync.upload()).rejects.toThrow(/unacked mutations pending/);
    expect(db.restore).toHaveBeenCalled();
    expect(deps.uploadBlob).toHaveBeenCalledTimes(1);
  });

  it('adopts server_version from conflict payload before retrying', async () => {
    const { deps } = createDeps();
    const sync = new DatabaseSync('s1', deps as never);
    sync.setBlobVersion(5);

    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });
    vi.spyOn(sync, 'downloadAndRestore').mockResolvedValue(true);

    deps.uploadBlob
      .mockRejectedValueOnce({
        status: 409,
        response: JSON.stringify({ error: 'version_conflict', server_version: 12 }),
      })
      .mockResolvedValueOnce({ version: 20 });

    await sync.upload();

    expect(deps.uploadBlob).toHaveBeenNthCalledWith(
      1,
      's1',
      new Uint8Array([7]),
      5,
      2,
      42,
      undefined
    );
    // The retry binds from the live cursor (the restore hook keeps cursor
    // and DB content in agreement).
    expect(deps.uploadBlob).toHaveBeenNthCalledWith(
      2,
      's1',
      new Uint8Array([7]),
      12,
      2,
      42,
      undefined
    );
    expect(sync.getBlobVersion()).toBe(20);
  });

  it('does not treat encryption_key_outdated as a version conflict', async () => {
    const { deps } = createDeps();
    const sync = new DatabaseSync('s1', deps as never);

    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });
    vi.spyOn(sync, 'downloadAndRestore');

    deps.uploadBlob.mockRejectedValueOnce({
      status: 409,
      response: JSON.stringify({ error: 'encryption_key_outdated', server_key_version: 4 }),
    });

    await expect(sync.upload()).rejects.toEqual(
      expect.objectContaining({
        status: 409,
      })
    );
    expect(sync.downloadAndRestore).not.toHaveBeenCalled();
    expect(deps.uploadBlob).toHaveBeenCalledTimes(1);
  });

  it('downloads, updates versions, and decrypts payload', async () => {
    const { deps } = createDeps();
    vi.spyOn(crypto, 'decryptAndDecompressDatabase').mockResolvedValue({
      decrypted: new Uint8Array([4, 5, 6]),
    });

    const sync = new DatabaseSync('s1', deps as never);
    const data = await sync.download();

    expect(data).toEqual(new Uint8Array([4, 5, 6]));
    expect(deps.setEncryptionKeyVersion).toHaveBeenCalledWith('s1', 3);
    expect(sync.getBlobVersion()).toBe(12);
    // The blob's bound mutation-log position is exposed for cursor seeding.
    expect(sync.getLastDownloadedMutationVersion()).toBe(34);
  });

  it('distinguishes unreachable API (throws) from absent snapshot (null)', async () => {
    const { deps } = createDeps();
    const sync = new DatabaseSync('s1', deps as never);

    // Unreachable API is transient — it must NOT read as "no snapshot
    // exists", which catch-up recovery treats as terminal (sync disabled).
    deps.checkApiHealth.mockResolvedValue(false);
    await expect(sync.download()).rejects.toBeInstanceOf(ApiUnreachableError);

    deps.checkApiHealth.mockResolvedValue(true);
    deps.downloadBlob.mockResolvedValue(null);
    expect(await sync.download()).toBeNull();
  });

  it('throws clear error when decrypt fails', async () => {
    const { deps } = createDeps();
    deps.getPassphrase.mockReturnValue('secret');

    vi.spyOn(crypto, 'decryptAndDecompressDatabase').mockRejectedValue(
      new Error('wrong key or password')
    );

    const sync = new DatabaseSync('s1', deps as never);
    await expect(sync.download()).rejects.toThrow('Decryption failed');
  });

  it('passes a blob bound to mutation 0 to the restore hook as 0, not as unbound', async () => {
    const { db, deps } = createDeps();
    deps.downloadBlob.mockResolvedValue({
      data: new Uint8Array([9, 9]),
      headers: new Headers({ 'X-Database-Version': '12', 'X-Mutation-Version': '0' }),
    });
    vi.spyOn(crypto, 'decryptAndDecompressDatabase').mockResolvedValue({
      decrypted: new Uint8Array([1, 1, 1]),
    });
    const sync = new DatabaseSync('s1', deps as never);

    await expect(sync.downloadAndRestore()).resolves.toBe(true);

    expect(db.restore).toHaveBeenCalledWith(new Uint8Array([1, 1, 1]));
    // undefined would leave the cursor where it was and skip the whole log.
    expect(deps.onDatabaseRestored).toHaveBeenCalledWith(0);
    expect(sync.getLastDownloadedMutationVersion()).toBe(0);
  });

  it('downloadAndRestore restores current db and threshold flush is reentrant-safe', async () => {
    const { db, deps } = createDeps();
    const sync = new DatabaseSync('s1', {
      ...deps,
      uploadPolicy: { mutationThreshold: 2 },
    } as never);
    vi.spyOn(sync, 'download').mockResolvedValue(new Uint8Array([8]));

    await expect(sync.downloadAndRestore()).resolves.toBe(true);
    expect(db.restore).toHaveBeenCalledWith(new Uint8Array([8]));

    const uploadSpy = vi
      .spyOn(sync, 'upload')
      .mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 0)));
    sync.scheduleUpload(); // 1 pending < threshold — arms timer only
    expect(uploadSpy).not.toHaveBeenCalled();
    sync.scheduleUpload(); // hits threshold — uploads
    sync.scheduleUpload(); // while in progress — no second upload
    sync.scheduleUpload();

    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(uploadSpy).toHaveBeenCalledTimes(1);

    sync.destroy();
  });

  it('debounces uploads: max-delay timer fires, unacked mutations defer', async () => {
    const { deps } = createDeps();
    const timers: (() => void)[] = [];
    const delays: number[] = [];
    const sync = new DatabaseSync('s1', {
      ...deps,
      uploadPolicy: { mutationThreshold: 100, maxDelayMs: 60_000, unackedRetryMs: 500 },
      setTimeout: (cb: () => void, ms: number) => {
        timers.push(cb);
        delays.push(ms);
        return timers.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: () => undefined,
    } as never);
    const uploadSpy = vi.spyOn(sync, 'upload').mockResolvedValue(undefined);

    // Nothing pending yet: flush is a no-op.
    sync.flushPendingUpload('test');
    expect(uploadSpy).not.toHaveBeenCalled();

    // Below threshold: only the max-delay timer is armed (once per batch).
    sync.scheduleUpload();
    sync.scheduleUpload();
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(delays).toEqual([60_000]);

    // Unacked mutations at fire time: defer with the retry delay.
    deps.hasUnackedMutations.mockReturnValue(true);
    timers[0]!();
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(delays).toEqual([60_000, 500]);

    // Acked by the retry: upload proceeds.
    deps.hasUnackedMutations.mockReturnValue(false);
    timers[1]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(uploadSpy).toHaveBeenCalledTimes(1);

    sync.destroy();
  });

  it('handles conflict retry edge cases and isVersionConflict detection branches', async () => {
    const { deps } = createDeps();
    const sync = new DatabaseSync('s1', deps as never);
    vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
      encrypted: new Uint8Array([7]),
      compressed: new Uint8Array([6]),
    });

    deps.uploadBlob.mockRejectedValueOnce({ response: 'version_conflict in response body' });
    vi.spyOn(sync, 'downloadAndRestore').mockResolvedValue(false);

    await sync.upload();
    expect(sync.downloadAndRestore).toHaveBeenCalled();
    expect(deps.uploadBlob).toHaveBeenCalledTimes(1);

    deps.uploadBlob
      .mockReset()
      .mockRejectedValueOnce(new Error('version_conflict message'))
      .mockResolvedValueOnce({ version: 33 });
    (sync.downloadAndRestore as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);
    await sync.upload();
    expect(deps.uploadBlob).toHaveBeenCalledTimes(2);
  });

  it('covers download/decrypt/restore failure branches', async () => {
    const { deps } = createDeps();
    const sync = new DatabaseSync('s1', deps as never);

    deps.getPassphrase.mockReturnValue(null);
    await expect(sync.download()).rejects.toThrow('No secret available');

    deps.getPassphrase.mockReturnValue('secret');
    vi.spyOn(crypto, 'decryptAndDecompressDatabase').mockRejectedValueOnce(new Error('io failure'));
    await expect(sync.download()).rejects.toThrow(
      'Failed to restore workspace snapshot from server'
    );

    vi.spyOn(sync, 'download').mockResolvedValueOnce(new Uint8Array([1]));
    deps.getDatabase.mockReturnValue(null);
    await expect(sync.downloadAndRestore()).rejects.toThrow('No database available for restore');
  });

  it('retries a held-back upload quietly, but warns about a real failure', async () => {
    vi.useFakeTimers();
    try {
      const { deps } = createDeps();
      const log = vi.fn();
      const sync = new DatabaseSync('s1', { ...deps, log } as never);
      const upload = vi
        .spyOn(sync, 'upload')
        .mockRejectedValueOnce(new UploadDeferredError('Deferred upload: an operation finished'))
        .mockRejectedValueOnce(Object.assign(new Error('Request failed'), { status: 503 }))
        .mockResolvedValue(undefined);

      sync.scheduleUpload();
      sync.flushPendingUpload('test');
      await vi.advanceTimersByTimeAsync(0);
      expect(log.mock.calls.filter(([level]) => level === 'warn')).toHaveLength(0);
      expect(log).toHaveBeenCalledWith(
        'debug',
        'Upload deferred; retry armed',
        expect.objectContaining({ reason: 'test' })
      );

      // The deferred retry runs on the short unacked cadence and this time fails for real.
      await vi.advanceTimersByTimeAsync(60_000);
      // (then the failed-upload retry follows and succeeds)
      expect(upload.mock.calls.length).toBeGreaterThanOrEqual(2);
      const warns = log.mock.calls.filter(([level]) => level === 'warn');
      expect(warns).toHaveLength(1);
      expect(warns[0][1]).toBe('Blob upload failed; retry armed');
      expect(warns[0][2].originalError).toBeInstanceOf(Error);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('never binds a snapshot while our sent changes are unconfirmed', () => {
    const encrypt = () =>
      vi.spyOn(crypto, 'compressAndEncryptDatabase').mockResolvedValue({
        encrypted: new Uint8Array([7]),
        compressed: new Uint8Array([6]),
      });

    it('waits for the acks, then uploads out-of-band content at the confirmed position', async () => {
      // 2026-11-01: the rate refresh's out-of-band upload ran right after
      // onboarding while #26-#27 were in flight and was bound to #25.
      encrypt();
      const { deps } = createDeps();
      let cursor = 25;
      let unacked = 2;
      deps.getMutationCursor.mockImplementation(() => cursor);
      deps.hasUnackedMutations.mockImplementation(() => unacked > 0);
      const sync = new DatabaseSync('s1', {
        ...deps,
        uploadPolicy: { outOfBandPollMs: 1, outOfBandWaitMs: 1_000 },
      } as never);

      const done = sync.upload({ outOfBand: true });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(deps.uploadBlob).not.toHaveBeenCalled();
      unacked = 0;
      cursor = 27;
      await done;

      expect(deps.uploadBlob).toHaveBeenCalledTimes(1);
      expect(deps.uploadBlob.mock.calls[0][4]).toBe(27);
      expect(deps.uploadBlob.mock.calls[0][5]).toBe(true);
    });

    it('waits while the cursor trails our own acks, too', async () => {
      encrypt();
      const { deps } = createDeps();
      let behind = true;
      const sync = new DatabaseSync('s1', {
        ...deps,
        isCursorBehindAcks: () => behind,
        uploadPolicy: { outOfBandPollMs: 1, outOfBandWaitMs: 1_000 },
      } as never);
      const done = sync.upload({ outOfBand: true });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(deps.uploadBlob).not.toHaveBeenCalled();
      behind = false;
      await done;
      expect(deps.uploadBlob).toHaveBeenCalledTimes(1);
    });

    it('waits while the log is being replayed or recovered', async () => {
      // 2026-11-24: the startup rate refresh uploaded an out-of-band snapshot
      // one second after a catch-up replay had failed, while the snapshot
      // restore was still running: the DB the replay could not apply to was
      // published, bound to a lower log position than the blob before it.
      encrypt();
      const { db, deps } = createDeps();
      let replaying = true;
      const sync = new DatabaseSync('s1', {
        ...deps,
        isReplayingLog: () => replaying,
        uploadPolicy: { outOfBandPollMs: 1, outOfBandWaitMs: 1_000 },
      } as never);
      const done = sync.upload({ outOfBand: true });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(deps.uploadBlob).not.toHaveBeenCalled();
      await expect(sync.upload()).rejects.toBeInstanceOf(UploadDeferredError);
      expect(db.backup).not.toHaveBeenCalled();
      replaying = false;
      await done;
      expect(deps.uploadBlob).toHaveBeenCalledTimes(1);
      expect(deps.uploadBlob.mock.calls[0][5]).toBe(true);
    });

    it('gives up instead of uploading a mislabelled snapshot', async () => {
      encrypt();
      const { deps } = createDeps();
      deps.hasUnackedMutations.mockReturnValue(true);
      const sync = new DatabaseSync('s1', {
        ...deps,
        uploadPolicy: { outOfBandPollMs: 1, outOfBandWaitMs: 10 },
      } as never);
      await expect(sync.upload({ outOfBand: true })).rejects.toThrow(/not confirmed in time/);
      expect(deps.uploadBlob).not.toHaveBeenCalled();
    });

    it('holds back a regular upload instead of capturing', async () => {
      encrypt();
      const { deps } = createDeps();
      deps.hasUnackedMutations.mockReturnValue(true);
      const sync = new DatabaseSync('s1', deps as never);
      await expect(sync.upload()).rejects.toBeInstanceOf(UploadDeferredError);
      expect(deps.uploadBlob).not.toHaveBeenCalled();
    });
  });
});
