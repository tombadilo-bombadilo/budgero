import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoAcceptedSpacesError } from './space-catalog-service';
import { RuntimeCoordinator } from './runtime-coordinator';
import { createStorageMock } from '../__tests__/storage-mock';
import { CancellationError } from '../utils/diagnostics';
import {
  ACTIVE_SPACE_STORAGE,
  BLOB_VERSION_STORAGE_PREFIX,
  MUTATION_CURSOR_STORAGE_PREFIX,
} from '../types/storage-keys';
import { FakeIndexedDBFactory } from '../__tests__/indexeddb-mock';
import { masterPasswordStore } from '../key-vault/master-password-store';

function createDb() {
  return {
    exec: vi.fn(),
    backup: vi.fn(async () => new Uint8Array([1, 2, 3])),
    restore: vi.fn(async () => undefined),
    close: vi.fn(),
    saveToOPFSPublic: vi.fn(async () => undefined),
    forceSave: vi.fn(async () => undefined),
  };
}

type RestoreTestContext = {
  dbSync: { downloadAndRestore(): Promise<boolean>; setBlobVersion(version: number): void };
  sync: { requestCatchUp(): boolean };
};

describe('RuntimeCoordinator', () => {
  const localStorageMock = createStorageMock();
  const sessionStorageMock = createStorageMock();

  afterEach(() => {
    (masterPasswordStore as unknown as { indexedDBStore: unknown }).indexedDBStore = null;
    localStorageMock.clear();
    sessionStorageMock.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function createCoordinator(
    overrides?: Partial<ConstructorParameters<typeof RuntimeCoordinator>[0]>
  ) {
    const queryClient = {
      invalidateQueries: vi.fn(async () => undefined),
      cancelQueries: vi.fn(),
      removeQueries: vi.fn(),
      clear: vi.fn(),
    };
    const deps = {
      getToken: vi.fn(async () => 'token'),
      checkApiHealth: vi.fn(async () => true),
      uploadBlob: vi.fn(async () => ({ version: 1 })),
      downloadBlob: vi.fn(async () => null),
      getProfile: vi.fn(async () => ({ primary_space_id: 'local-core-space' })),
      listSpaces: vi.fn(async () => [
        {
          space_id: 'local-core-space',
          display_name: 'Test Space',
          owner_user_id: 'u1',
          role: 'owner',
          invitation_status: 'accepted',
          encrypted_space_key: '',
          created_at: '2024-01-01',
        },
      ]),
      uploadEncryptedKey: vi.fn(async () => undefined),
      cleanupStaleSpaceDatabases: vi.fn(async () => undefined),
      cleanupDatabaseFile: vi.fn(async () => undefined),
      createDatabase: vi.fn(async () => createDb()),
      executeOp: vi.fn(async () => ({ ok: true })),
      getUndoSpec: vi.fn(() => undefined),
      getInvalidatesForOp: vi.fn(() => undefined),
      getQueryClient: vi.fn(() => queryClient),
      pushUndo: vi.fn(),
      clearUndo: vi.fn(),
      recordHistory: vi.fn(),
      onAnalyticsEvent: vi.fn(),
      isSelfHostable: false,
      // Skips the server snapshot check during activation so tests init from
      // a locally-created database, mirroring the E2E harness.
      isE2E: true,
      opfsSuffix: '_sas',
      runtimeLog: vi.fn(),
      ...overrides,
    };

    return { coordinator: new RuntimeCoordinator(deps), deps, queryClient };
  }

  it('initializes from account data the app already loaded, and keeps those queries cached', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);

    const { coordinator, deps, queryClient } = createCoordinator({
      isAccountQuery: (queryKey) => queryKey[0] === 'profile' || queryKey[0] === 'budget-spaces',
    });
    const spaces = await deps.listSpaces();
    deps.listSpaces.mockClear();

    await coordinator.init({
      masterPassword: 'master',
      queryClient,
      accountData: { profile: { primary_space_id: 'local-core-space' }, spaces },
    });

    expect(coordinator.state).toBe('Ready');
    expect(coordinator.getActiveSpaceId()).toBe('local-core-space');
    expect(deps.getProfile).not.toHaveBeenCalled();
    expect(deps.listSpaces).not.toHaveBeenCalled();

    // Only space-scoped queries are dropped; the cache is not wiped.
    expect(queryClient.clear).not.toHaveBeenCalled();
    expect(queryClient.removeQueries).toHaveBeenCalledTimes(1);
    const { predicate } = queryClient.removeQueries.mock.calls[0][0] as {
      predicate(query: { queryKey: readonly unknown[] }): boolean;
    };
    expect(predicate({ queryKey: ['profile'] })).toBe(false);
    expect(predicate({ queryKey: ['budget-spaces'] })).toBe(false);
    expect(predicate({ queryKey: ['budgets', 'local-core-space'] })).toBe(true);
  });

  it('wipes the query cache on init when the account data was not handed over', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);

    const { coordinator, deps, queryClient } = createCoordinator({
      isAccountQuery: (queryKey) => queryKey[0] === 'profile',
    });

    await coordinator.init({ masterPassword: 'master', queryClient });

    expect(deps.getProfile).toHaveBeenCalledTimes(1);
    expect(deps.listSpaces).toHaveBeenCalledTimes(1);
    expect(queryClient.clear).toHaveBeenCalled();
    expect(queryClient.removeQueries).toHaveBeenCalledWith();
  });

  it('reports Ready only after the app has bound its services to the new database', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);

    const seen: string[] = [];
    let coordinatorRef: RuntimeCoordinator | undefined;
    const { coordinator, queryClient } = createCoordinator({
      onDatabaseActivated: async () => {
        await Promise.resolve();
        seen.push(`${coordinatorRef?.state}:${coordinatorRef?.getDatabase() ? 'db' : 'no-db'}`);
      },
    });
    coordinatorRef = coordinator;

    await coordinator.init({ masterPassword: 'master', queryClient });

    expect(seen).toEqual(['Initializing:db']);
    expect(coordinator.state).toBe('Ready');
  });

  it('fails init when binding the services fails', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);

    const { coordinator, queryClient } = createCoordinator({
      onDatabaseActivated: async () => {
        throw new Error('services failed');
      },
    });

    await expect(coordinator.init({ masterPassword: 'master', queryClient })).rejects.toThrow(
      'services failed'
    );
    expect(coordinator.state).toBe('Error');
  });

  it('initializes the runtime and exposes accessors', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);

    const { coordinator, queryClient } = createCoordinator();
    const states: string[] = [];
    coordinator.onStateChange((state) => states.push(state));

    await coordinator.init({ masterPassword: 'master', queryClient });

    expect(coordinator.state).toBe('Ready');
    expect(coordinator.isInitialized()).toBe(true);
    expect(coordinator.getDatabase()).not.toBeNull();
    expect(coordinator.getActiveSpaceId()).toBe('local-core-space');
    expect(coordinator.getQueryClient()).toBe(queryClient);
    expect(coordinator.exportSpaceKey()).toBeTruthy();
    expect(states).toContain('Initializing');
    expect(states).toContain('Ready');

    const result = await coordinator.executeMutation({
      op: 'budgets.create',
      payload: { budget_id: 7 },
    });
    expect(result.queued || result.synced).toBe(true);

    expect(await coordinator.hasQueuedMutations()).toBe(true);
    expect(coordinator.hasQueuedMutationsNow()).toBe(true);
    expect(await coordinator.getQueueLength()).toBeGreaterThan(0);
    expect(coordinator.peekQueueLength()).toBeGreaterThan(0);

    await coordinator.save();
    await coordinator.downloadLatest();

    coordinator.scheduleSnapshotUpload();
    coordinator.addToSyncQueue({
      id: 'm2',
      op: 'tx.create',
      args: {},
      baseVersion: 0,
      timestamp: new Date(),
      spaceId: 'desktop',
    });

    await expect(coordinator.incrementEncryptionKeyVersion()).rejects.toThrow(
      'WebSocket not connected'
    );
    await expect(coordinator.sendMutation({ id: 'm3', op: 'tx.update', args: {} })).resolves.toBe(
      false
    );

    const activeSpaceId = coordinator.getActiveSpaceId();
    if (!activeSpaceId) {
      throw new Error('Expected active space id');
    }
    const key = await coordinator.requireSpaceKey(activeSpaceId);
    expect(key).toBeInstanceOf(Uint8Array);

    const overlaySpy = vi.fn();
    const connSpy = vi.fn();
    const syncSpy = vi.fn();
    coordinator.onOverlayChange(overlaySpy);
    coordinator.onConnectionChange(connSpy);
    coordinator.onSyncStatus(syncSpy);

    (coordinator as unknown as { events: { emitOverlay(p: 'syncing'): void } }).events.emitOverlay(
      'syncing'
    );
    expect(overlaySpy).toHaveBeenCalledWith('syncing');

    coordinator.destroy();
    expect(coordinator.state).toBe('Destroyed');
    expect(coordinator.isInitialized()).toBe(false);
  });

  it('downloads the latest blob when an out-of-band version is announced', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const { coordinator, deps, queryClient } = createCoordinator();
    await coordinator.init({ masterPassword: 'master', queryClient });
    expect(deps.downloadBlob).not.toHaveBeenCalled();

    // init stamps lastSnapshotDownloadAt, which would rate-limit the
    // download this test asserts — reset it, as five real seconds would.
    (coordinator as unknown as { lastSnapshotDownloadAt: number }).lastSnapshotDownloadAt = 0;

    const handler = coordinator as unknown as {
      handleRemoteBlobVersion(spaceId: string, version: number): void;
    };

    // Announcements for other spaces or stale versions are ignored.
    handler.handleRemoteBlobVersion('some-other-space', 99);
    await vi.waitFor(() => expect(deps.downloadBlob).not.toHaveBeenCalled());

    // An out-of-band blob for the active space triggers an actual download —
    // its content is not in the mutation log, so nothing else will ever
    // deliver it to this device.
    handler.handleRemoteBlobVersion('local-core-space', 99);
    await vi.waitFor(() => expect(deps.downloadBlob).toHaveBeenCalledWith('local-core-space'));

    coordinator.destroy();
  });

  describe('out-of-band blob announcements', () => {
    type BlobTestContext = {
      dbSync: { setBlobVersion(version: number): void; getBlobVersion(): number | undefined };
    };
    type BlobTestCoordinator = {
      handleRemoteBlobVersion(spaceId: string, version: number): void;
      lastSnapshotDownloadAt: number;
      remoteBlobRetryTimer: ReturnType<typeof setTimeout> | null;
      activeContext: BlobTestContext;
    };

    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    async function setup() {
      vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
      vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
      const created = createCoordinator();
      await created.coordinator.init({
        masterPassword: 'master',
        queryClient: created.queryClient,
      });
      const internals = created.coordinator as unknown as BlobTestCoordinator;
      internals.activeContext.dbSync.setBlobVersion(1);
      return { ...created, internals, ctx: internals.activeContext };
    }

    /** Our own out-of-band upload; its HTTP response is held until released. */
    function holdUploadResponse(deps: ReturnType<typeof createCoordinator>['deps']) {
      const response = deferred<{ version: number }>();
      const sent = deferred<void>();
      vi.mocked(deps.uploadBlob).mockImplementationOnce(async () => {
        sent.resolve();
        return response.promise;
      });
      return { response, sent: sent.promise };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('does not re-download its own upload announced before the upload response', async () => {
      const { coordinator, deps, internals, ctx } = await setup();
      internals.lastSnapshotDownloadAt = 0; // no rate limit: would download at once
      const cursorBefore = coordinator.getSyncCursor();
      const restore = vi.spyOn(ctx.dbSync as never, 'downloadAndRestore');

      const upload = holdUploadResponse(deps);
      const saving = coordinator.save({ outOfBand: true });
      await upload.sent;

      // The server broadcasts the new blob to every client of the space,
      // including us, before our upload's HTTP response arrives.
      internals.handleRemoteBlobVersion('local-core-space', 2);
      upload.response.resolve({ version: 2 });
      await saving;
      await new Promise((r) => setTimeout(r, 20));

      expect(deps.downloadBlob).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();
      expect(ctx.dbSync.getBlobVersion()).toBe(2);
      expect(coordinator.getSyncCursor()).toBe(cursorBefore);
      expect(internals.remoteBlobRetryTimer).toBeNull();
      coordinator.destroy();
    });

    it('does not re-download its own upload via the rate-limited retry', async () => {
      const { coordinator, deps, internals, ctx } = await setup();
      internals.lastSnapshotDownloadAt = Date.now(); // load-time download just ran
      const cursorBefore = coordinator.getSyncCursor();
      const restore = vi.spyOn(ctx.dbSync as never, 'downloadAndRestore');

      const upload = holdUploadResponse(deps);
      const saving = coordinator.save({ outOfBand: true });
      await upload.sent;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      internals.handleRemoteBlobVersion('local-core-space', 2);
      await vi.advanceTimersByTimeAsync(10);
      upload.response.resolve({ version: 2 });
      await saving;

      // Past the rate-limit window, the armed retry (if any) fires.
      internals.lastSnapshotDownloadAt = 0;
      await vi.advanceTimersByTimeAsync(6000);

      expect(deps.downloadBlob).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();
      expect(coordinator.getSyncCursor()).toBe(cursorBefore);
      coordinator.destroy();
    });

    it('re-checks the version before the rate-limited retry downloads', async () => {
      const { coordinator, deps, internals, ctx } = await setup();
      internals.lastSnapshotDownloadAt = Date.now();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      // Announced with no upload of ours visibly in flight (e.g. it is only
      // recorded afterwards): the download is rate-limited and a retry armed.
      internals.handleRemoteBlobVersion('local-core-space', 2);
      await vi.advanceTimersByTimeAsync(10);
      expect(internals.remoteBlobRetryTimer).not.toBeNull();

      // By the time the retry fires, the version is known (our upload's
      // response recorded it): nothing to download.
      ctx.dbSync.setBlobVersion(2);
      internals.lastSnapshotDownloadAt = 0;
      await vi.advanceTimersByTimeAsync(6000);

      expect(deps.downloadBlob).not.toHaveBeenCalled();
      coordinator.destroy();
    });

    it("still downloads another client's blob through the rate-limited retry", async () => {
      const { coordinator, deps, internals } = await setup();
      internals.lastSnapshotDownloadAt = Date.now();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      internals.handleRemoteBlobVersion('local-core-space', 5);
      await vi.advanceTimersByTimeAsync(10);
      expect(deps.downloadBlob).not.toHaveBeenCalled();
      expect(internals.remoteBlobRetryTimer).not.toBeNull();

      internals.lastSnapshotDownloadAt = 0;
      await vi.advanceTimersByTimeAsync(6000);
      expect(deps.downloadBlob).toHaveBeenCalledWith('local-core-space');
      coordinator.destroy();
    });

    it("still downloads another client's newer blob announced during our upload", async () => {
      const { coordinator, deps, internals } = await setup();
      internals.lastSnapshotDownloadAt = 0;

      const upload = holdUploadResponse(deps);
      const saving = coordinator.save({ outOfBand: true });
      await upload.sent;

      // Another client's blob (v3) lands right after ours (v2).
      internals.handleRemoteBlobVersion('local-core-space', 3);
      await new Promise((r) => setTimeout(r, 10));
      expect(deps.downloadBlob).not.toHaveBeenCalled(); // waits for our upload

      upload.response.resolve({ version: 2 });
      await saving;
      await vi.waitFor(() => expect(deps.downloadBlob).toHaveBeenCalledWith('local-core-space'));
      coordinator.destroy();
    });

    it('ignores announcements for a version it already has', async () => {
      const { coordinator, deps, internals, ctx } = await setup();
      internals.lastSnapshotDownloadAt = 0;
      ctx.dbSync.setBlobVersion(5);

      internals.handleRemoteBlobVersion('local-core-space', 5);
      internals.handleRemoteBlobVersion('local-core-space', 4);
      await new Promise((r) => setTimeout(r, 20));

      expect(deps.downloadBlob).not.toHaveBeenCalled();
      expect(internals.remoteBlobRetryTimer).toBeNull();
      coordinator.destroy();
    });
  });

  it('replays the log tail after a snapshot restore', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const { coordinator, queryClient } = createCoordinator();
    await coordinator.init({ masterPassword: 'master', queryClient });
    (coordinator as unknown as { lastSnapshotDownloadAt: number }).lastSnapshotDownloadAt = 0;

    const ctx = (coordinator as unknown as { activeContext: RestoreTestContext }).activeContext;
    vi.spyOn(ctx.dbSync, 'downloadAndRestore').mockResolvedValue(true);
    const requestCatchUp = vi.spyOn(ctx.sync, 'requestCatchUp').mockReturnValue(true);

    // The restore reseeds the cursor to the blob's bound version, which can
    // be behind the log head: without a catch-up the device stays behind.
    await coordinator.downloadLatest();
    expect(requestCatchUp).toHaveBeenCalledTimes(1);

    coordinator.destroy();
  });

  describe('prepareDerivedUpload', () => {
    async function setup(state: () => Promise<unknown>) {
      vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
      vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
      const getDatabaseState = vi.fn(async () => null as never);
      const { coordinator, queryClient } = createCoordinator({ getDatabaseState });
      await coordinator.init({ masterPassword: 'master', queryClient });
      const ctx = (
        coordinator as unknown as {
          activeContext: {
            dbSync: { setBlobVersion(v: number): void; getBlobVersion(): number | undefined };
            sync: {
              setLocalVersion(v: number): void;
              getLocalVersion(): number;
              requestCatchUp(): boolean;
            };
          };
        }
      ).activeContext;
      ctx.dbSync.setBlobVersion(5);
      ctx.sync.setLocalVersion(17);
      const catchUp = vi.spyOn(ctx.sync, 'requestCatchUp').mockReturnValue(true);
      const download = vi.spyOn(coordinator, 'downloadLatest').mockImplementation(async () => {
        ctx.dbSync.setBlobVersion(99);
      });
      getDatabaseState.mockImplementation(state as never);
      return { coordinator, ctx, catchUp, download };
    }

    it('refuses while the log has changes this device has not applied', async () => {
      const { coordinator, ctx, catchUp } = await setup(async () => ({
        version: 5,
        mutation_version: 40,
        out_of_band_version: 5,
      }));
      expect(await coordinator.prepareDerivedUpload()).toBe(false);
      expect(catchUp).toHaveBeenCalledTimes(1);
      // The changes 18-40 must still be fetched.
      expect(ctx.sync.getLocalVersion()).toBe(17);
      coordinator.destroy();
    });

    it("downloads another device's newer out-of-band snapshot instead", async () => {
      const { coordinator, download } = await setup(async () => ({
        version: 7,
        mutation_version: 17,
        out_of_band_version: 6,
      }));
      expect(await coordinator.prepareDerivedUpload()).toBe(false);
      expect(download).toHaveBeenCalledTimes(1);
      coordinator.destroy();
    });

    it('allows a device that has everything, and notes a newer in-band snapshot', async () => {
      const { coordinator, ctx, download } = await setup(async () => ({
        version: 7,
        mutation_version: 17,
        out_of_band_version: 4,
      }));
      expect(await coordinator.prepareDerivedUpload()).toBe(true);
      expect(ctx.dbSync.getBlobVersion()).toBe(7);
      expect(download).not.toHaveBeenCalled();
      coordinator.destroy();
    });

    it('refuses when the server state is unknown, allows when there is no snapshot yet', async () => {
      const failing = await setup(async () => {
        throw new Error('network');
      });
      expect(await failing.coordinator.prepareDerivedUpload()).toBe(false);
      failing.coordinator.destroy();

      const empty = await setup(async () => null);
      expect(await empty.coordinator.prepareDerivedUpload()).toBe(true);
      empty.coordinator.destroy();
    });
  });

  it('skips the reconnect download when the server blob is already known', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const getDatabaseState = vi.fn(async () => ({ version: 5, mutation_version: 40 }));
    const { coordinator, queryClient } = createCoordinator({ getDatabaseState });
    await coordinator.init({ masterPassword: 'master', queryClient });
    (coordinator as unknown as { lastSnapshotDownloadAt: number }).lastSnapshotDownloadAt = 0;

    const ctx = (coordinator as unknown as { activeContext: RestoreTestContext }).activeContext;
    const restore = vi.spyOn(ctx.dbSync, 'downloadAndRestore').mockResolvedValue(true);
    vi.spyOn(ctx.sync, 'requestCatchUp').mockReturnValue(true);
    const reconnectDownload = () =>
      (
        coordinator as unknown as { downloadIfServerSnapshotNewer(): Promise<void> }
      ).downloadIfServerSnapshotNewer();

    // Same blob this device already has (it uploaded it): restoring would
    // only roll the DB back to the blob's bound mutation version.
    ctx.dbSync.setBlobVersion(5);
    await reconnectDownload();
    expect(restore).not.toHaveBeenCalled();

    // A newer blob (e.g. an out-of-band import while offline) is downloaded.
    getDatabaseState.mockResolvedValueOnce({ version: 6, mutation_version: 40 });
    await reconnectDownload();
    expect(restore).toHaveBeenCalledTimes(1);

    coordinator.destroy();
  });

  it('re-downloads on demand without the rate limit and reports failures', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const { coordinator, deps, queryClient } = createCoordinator();
    await coordinator.init({ masterPassword: 'master', queryClient });

    await expect(coordinator.redownloadFromServer()).resolves.toEqual({
      restored: false,
      catchUpRequested: false,
    });
    await coordinator.redownloadFromServer();
    expect(deps.downloadBlob).toHaveBeenCalledTimes(2);

    deps.downloadBlob.mockRejectedValueOnce(new Error('boom'));
    await expect(coordinator.redownloadFromServer()).rejects.toThrow(
      'Failed to restore workspace snapshot'
    );

    expect(coordinator.getSyncDiagnostics()).toMatchObject({
      spaceId: 'local-core-space',
      cursor: 0,
      connected: false,
      pendingCount: 0,
    });
    await expect(coordinator.getPendingMutations()).resolves.toEqual([]);

    coordinator.destroy();
    expect(coordinator.getSyncDiagnostics()).toBeNull();
  });

  it('guards mutation and switching by state', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const { coordinator } = createCoordinator();

    await expect(coordinator.executeMutation({ op: 'x', payload: {} })).rejects.toThrow(
      'Cannot execute mutations in state: Idle'
    );

    await expect(coordinator.switchSpace('s1')).rejects.toThrow(
      'Cannot switch space in state: Idle'
    );
  });

  it('lets a mutation started during a reconnection run once it ends', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);

    const { coordinator, queryClient } = createCoordinator();
    await coordinator.init({ masterPassword: 'master', queryClient });
    const setState = (next: string) =>
      (coordinator as unknown as { trySetState(next: string): boolean }).trySetState(next);

    // A new workspace's socket connects while its setup writes (the demo
    // seed, 2026-12-04): the reconnection briefly owns the state.
    expect(setState('Reconnecting')).toBe(true);
    let settled = false;
    const pending = coordinator
      .executeMutation({ op: 'budgets.create', payload: { budget_id: 9 } })
      .finally(() => {
        settled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    setState('Ready');
    const result = await pending;
    expect(result.queued || result.synced).toBe(true);
  });

  it('gives up on a reconnection that does not end', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);

    const { coordinator, queryClient } = createCoordinator({ reconnectMutationWaitMs: 20 });
    await coordinator.init({ masterPassword: 'master', queryClient });
    (coordinator as unknown as { trySetState(next: string): boolean }).trySetState('Reconnecting');

    await expect(
      coordinator.executeMutation({ op: 'budgets.create', payload: { budget_id: 9 } })
    ).rejects.toThrow('Cannot execute mutations in state: Reconnecting');
  });

  it('supports noop init while preserving replacement queryClient', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const { coordinator } = createCoordinator();
    const qc1 = {
      invalidateQueries: vi.fn(async () => undefined),
      cancelQueries: vi.fn(),
      removeQueries: vi.fn(),
      clear: vi.fn(),
    };
    const qc2 = {
      invalidateQueries: vi.fn(async () => undefined),
      cancelQueries: vi.fn(),
      removeQueries: vi.fn(),
      clear: vi.fn(),
    };

    await coordinator.init({ masterPassword: 'master', queryClient: qc1 });
    await coordinator.init({ queryClient: qc2 });

    expect(coordinator.getQueryClient()).toBe(qc2);

    coordinator.destroy();
  });

  it('reseeds sync state from authoritative server state', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const { coordinator } = createCoordinator({
      getDatabaseState: vi.fn(async () => ({ version: 12, mutation_version: 77 })),
    });

    await coordinator.init({ masterPassword: 'master' });
    await coordinator.reseedSyncStateFromServer();

    expect(localStorageMock.getItem(`${MUTATION_CURSOR_STORAGE_PREFIX}local-core-space`)).toBe(
      '77'
    );
    expect(localStorageMock.getItem(`${BLOB_VERSION_STORAGE_PREFIX}local-core-space`)).toBe('12');

    coordinator.destroy();
  });

  it('keeps the mutation cursor when reseed cannot obtain authoritative mutation version', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    localStorageMock.setItem(`${MUTATION_CURSOR_STORAGE_PREFIX}local-core-space`, '42');

    const { coordinator } = createCoordinator({
      getDatabaseState: vi.fn(async () => ({ version: 13 })),
    });

    await coordinator.init({ masterPassword: 'master' });
    await coordinator.reseedSyncStateFromServer();

    // An absent mutation_version is indistinguishable from a transient
    // server-side failure — clearing here used to trigger a full-log replay
    // onto a populated DB. The cursor must survive untouched.
    expect(localStorageMock.getItem(`${MUTATION_CURSOR_STORAGE_PREFIX}local-core-space`)).toBe(
      '42'
    );
    expect(localStorageMock.getItem(`${BLOB_VERSION_STORAGE_PREFIX}local-core-space`)).toBe('13');

    coordinator.destroy();
  });

  it('keeps the mutation cursor when the reseed state fetch throws', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    localStorageMock.setItem(`${MUTATION_CURSOR_STORAGE_PREFIX}local-core-space`, '42');

    const { coordinator } = createCoordinator({
      getDatabaseState: vi.fn(async () => {
        throw new Error('network blip');
      }),
    });

    await coordinator.init({ masterPassword: 'master' });
    await coordinator.reseedSyncStateFromServer();

    expect(localStorageMock.getItem(`${MUTATION_CURSOR_STORAGE_PREFIX}local-core-space`)).toBe(
      '42'
    );

    coordinator.destroy();
  });

  it('deduplicates concurrent init calls while initialization is in progress', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    let releaseDbLoad: (() => void) | null = null;
    const dbGate = new Promise<void>((resolve) => {
      releaseDbLoad = resolve;
    });

    const qc1 = {
      invalidateQueries: vi.fn(async () => undefined),
      cancelQueries: vi.fn(),
      removeQueries: vi.fn(),
      clear: vi.fn(),
    };
    const qc2 = {
      invalidateQueries: vi.fn(async () => undefined),
      cancelQueries: vi.fn(),
      removeQueries: vi.fn(),
      clear: vi.fn(),
    };

    const { coordinator } = createCoordinator({
      createDatabase: vi.fn(async () => {
        await dbGate;
        return createDb();
      }),
    });

    const init1 = coordinator.init({ masterPassword: 'master', queryClient: qc1 });
    await Promise.resolve();
    expect(coordinator.state).toBe('Initializing');

    const init2 = coordinator.init({ queryClient: qc2 });

    releaseDbLoad?.();
    await Promise.all([init1, init2]);

    expect(coordinator.state).toBe('Ready');
    expect(coordinator.getQueryClient()).toBe(qc2);

    coordinator.destroy();
  });

  it('swallows refresh errors and exposes internal transition guard behavior', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const { coordinator } = createCoordinator({
      listSpaces: vi.fn(async () => {
        throw new Error('offline');
      }),
    });

    await coordinator.init({ masterPassword: 'master' }).catch(() => undefined);
    await expect(coordinator.refreshSpaces()).resolves.toBeUndefined();

    expect(
      (
        coordinator as unknown as {
          trySetState: (s: string) => boolean;
        }
      ).trySetState('Ready')
    ).toBe(false);

    coordinator.destroy();
  });

  it('does not report a refresh that finds no workspace left', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    const runtimeLog = vi.fn();
    const { coordinator } = createCoordinator({ runtimeLog });
    const lifecycle = (
      coordinator as unknown as {
        lifecycle: { refreshSpaces(cb: (spaceId: string) => Promise<void>): Promise<void> };
      }
    ).lifecycle;

    // A cancelled onboarding import just deleted the account's only workspace.
    lifecycle.refreshSpaces = vi.fn(async () => {
      throw new NoAcceptedSpacesError();
    });
    await expect(coordinator.refreshSpaces()).resolves.toBeUndefined();
    expect(runtimeLog).toHaveBeenCalledWith(
      'info',
      'RuntimeCoordinator',
      'No workspaces left after refresh',
      undefined
    );
    expect(runtimeLog).not.toHaveBeenCalledWith(
      'warn',
      'RuntimeCoordinator',
      'Failed to refresh spaces',
      expect.anything()
    );

    // A real failure is still reported.
    lifecycle.refreshSpaces = vi.fn(async () => {
      throw new Error('network down');
    });
    await coordinator.refreshSpaces();
    expect(runtimeLog).toHaveBeenCalledWith(
      'warn',
      'RuntimeCoordinator',
      'Failed to refresh spaces',
      expect.any(Object)
    );

    coordinator.destroy();
  });

  it('runs init/switch flow and context-dependent coordinator paths', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = 1;

        static CONNECTING = 0;

        readyState = 1;

        onopen: (() => void) | null = null;

        onclose: (() => void) | null = null;

        onerror: (() => void) | null = null;

        onmessage: ((event: { data: string }) => void) | null = null;

        constructor(_url: string) {}

        send(_data: string): void {}

        close(): void {}
      } as unknown as typeof WebSocket
    );

    const spaces = [
      {
        space_id: 's1',
        display_name: 'One',
        owner_user_id: 'u1',
        role: 'owner',
        invitation_status: 'accepted',
        encrypted_space_key: '',
        created_at: '2024-01-01',
      },
      {
        space_id: 's2',
        display_name: 'Two',
        owner_user_id: 'u1',
        role: 'owner',
        invitation_status: 'accepted',
        encrypted_space_key: '',
        created_at: '2024-01-01',
      },
    ];
    const throwingQc = {
      invalidateQueries: vi.fn(async () => undefined),
      cancelQueries: vi.fn(() => {
        throw new Error('cancel');
      }),
      removeQueries: vi.fn(() => {
        throw new Error('remove');
      }),
      clear: vi.fn(() => {
        throw new Error('clear');
      }),
    };

    const { coordinator } = createCoordinator({
      isE2E: false,
      listSpaces: vi.fn(async () => spaces),
      getProfile: vi.fn(async () => ({ primary_space_id: 's1' })),
      getQueryClient: vi.fn(() => throwingQc),
    });

    await coordinator.init({ masterPassword: 'master' });
    expect(coordinator.state).toBe('Ready');
    expect(coordinator.getActiveSpaceId()).toBe('s1');
    expect(coordinator.getEncryption()).not.toBeNull();
    expect(coordinator.getSpacePassphrase('s1')).toBeTruthy();

    // Same space -> no-op branch.
    await coordinator.switchSpace('s1');

    await expect(coordinator.switchSpace('missing')).rejects.toThrow(
      'Requested workspace is not available to this user'
    );

    await coordinator.switchSpace('s2', {
      forceSnapshotDownload: true,
      skipServerDownload: true,
    });
    expect(coordinator.getActiveSpaceId()).toBe('s2');

    expect(
      (
        coordinator as unknown as {
          trySetState(next: 'Degraded'): boolean;
        }
      ).trySetState('Degraded')
    ).toBe(true);

    const ctx = (
      coordinator as unknown as {
        session: {
          getContext(): {
            dbSync: { downloadAndRestore(): Promise<boolean> };
            offlineQueue: { add(m: unknown): Promise<void> };
          } | null;
        };
      }
    ).session.getContext();
    if (!ctx) {
      throw new Error('Expected active context');
    }
    vi.spyOn(ctx.dbSync, 'downloadAndRestore').mockResolvedValue(true);
    (coordinator as unknown as { lastSnapshotDownloadAt: number }).lastSnapshotDownloadAt = 0;
    await coordinator.downloadLatest();
    await coordinator.downloadLatest();

    vi.spyOn(ctx.offlineQueue, 'add').mockRejectedValue(new Error('queue failed'));
    coordinator.addToSyncQueue({
      id: 'q1',
      op: 'tx.create',
      args: {},
      baseVersion: 0,
      timestamp: new Date(),
      spaceId: 's2',
    });
    await Promise.resolve();

    (
      coordinator as unknown as {
        lifecycle: { refreshSpaces(cb: (spaceId: string) => Promise<void>): Promise<void> };
      }
    ).lifecycle.refreshSpaces = vi.fn(async (fallback) => {
      await fallback('s2');
    });
    await coordinator.refreshSpaces();

    coordinator.destroy();

    await expect(coordinator.incrementEncryptionKeyVersion()).rejects.toThrow(
      'SyncTransport not initialized'
    );
    await expect(coordinator.sendMutation({ id: 'x', op: 'tx.update', args: {} })).resolves.toBe(
      false
    );
  });

  it('resets from Destroyed state and exposes init failure state transition', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const { coordinator } = createCoordinator();
    await coordinator.init({ masterPassword: 'master' });
    coordinator.destroy();
    expect(coordinator.state).toBe('Destroyed');

    await coordinator.init({ masterPassword: 'master' });
    expect(coordinator.state).toBe('Ready');

    localStorageMock.clear();
    const failing = createCoordinator({
      listSpaces: vi.fn(async () => []),
    }).coordinator;

    await expect(failing.init({ masterPassword: 'master' })).rejects.toThrow();
    expect(failing.state).toBe('Error');
    failing.destroy();
  });

  it('covers no-active-context guards and init cancellation path', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);

    const { coordinator } = createCoordinator();
    (coordinator as unknown as { applyIntent(intent: string): void }).applyIntent('unknown:intent');
    expect(coordinator.state).toBe('Idle');
    expect((coordinator as unknown as { signal: AbortSignal }).signal).toBeInstanceOf(AbortSignal);

    (
      coordinator as unknown as {
        stateMachine: { transition(next: 'Initializing' | 'Ready'): void };
      }
    ).stateMachine.transition('Initializing');
    (
      coordinator as unknown as {
        stateMachine: { transition(next: 'Initializing' | 'Ready'): void };
      }
    ).stateMachine.transition('Ready');

    await expect(coordinator.executeMutation({ op: 'tx.create', payload: {} })).rejects.toThrow(
      'No active workspace'
    );
    expect(coordinator.getDatabase()).toBeNull();
    expect(coordinator.getEncryption()).toBeNull();
    // No active space → no key to export.
    expect(coordinator.exportSpaceKey()).toBeFalsy();
    expect(await coordinator.hasQueuedMutations()).toBe(false);
    expect(coordinator.hasQueuedMutationsNow()).toBe(false);
    expect(await coordinator.getQueueLength()).toBe(0);
    expect(coordinator.peekQueueLength()).toBe(0);

    const cancelInit = createCoordinator().coordinator;
    (
      cancelInit as unknown as {
        lifecycle: { initialize(args: unknown): Promise<void> };
      }
    ).lifecycle.initialize = vi.fn(async () => {
      throw new CancellationError();
    });
    await expect(cancelInit.init({ masterPassword: 'master' })).resolves.toBeUndefined();
  });

  it('covers cancellation/non-error fallback branches in switch, queue, refresh and cleanup', async () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = 1;

        static CONNECTING = 0;

        readyState = 1;

        onopen: (() => void) | null = null;

        onclose: (() => void) | null = null;

        onerror: (() => void) | null = null;

        onmessage: ((event: { data: string }) => void) | null = null;

        constructor(_url: string) {}

        send(_data: string): void {}

        close(): void {}
      } as unknown as typeof WebSocket
    );

    const spaces = [
      {
        space_id: 's1',
        display_name: 'One',
        owner_user_id: 'u1',
        role: 'owner',
        invitation_status: 'accepted',
        encrypted_space_key: '',
        created_at: '2024-01-01',
      },
      {
        space_id: 's2',
        display_name: 'Two',
        owner_user_id: 'u1',
        role: 'owner',
        invitation_status: 'accepted',
        encrypted_space_key: '',
        created_at: '2024-01-01',
      },
    ];
    const runtimeLog = vi.fn();
    const { coordinator } = createCoordinator({
      isE2E: false,
      listSpaces: vi.fn(async () => spaces),
      getProfile: vi.fn(async () => ({ primary_space_id: 's1' })),
      runtimeLog,
    });

    await coordinator.init({ masterPassword: 'master' });
    (
      coordinator as unknown as {
        lifecycle: { switchSpace(args: unknown): Promise<void> };
      }
    ).lifecycle.switchSpace = vi.fn(async () => {
      throw new CancellationError();
    });
    await expect(coordinator.switchSpace('s2')).resolves.toBeUndefined();

    const ctx = (
      coordinator as unknown as {
        session: { getContext(): { offlineQueue: { add(m: unknown): Promise<void> } } | null };
      }
    ).session.getContext();
    if (!ctx) {
      throw new Error('Expected active context');
    }
    vi.spyOn(ctx.offlineQueue, 'add').mockRejectedValue('queue failed');
    coordinator.addToSyncQueue({
      id: 'q3',
      op: 'tx.create',
      args: {},
      baseVersion: 0,
      timestamp: new Date(),
      spaceId: 's1',
    });
    await Promise.resolve();

    (
      coordinator as unknown as {
        lifecycle: { refreshSpaces(cb: (spaceId: string) => Promise<void>): Promise<void> };
      }
    ).lifecycle.refreshSpaces = vi.fn(async () => {
      throw 'refresh failed';
    });
    await expect(coordinator.refreshSpaces()).resolves.toBeUndefined();
    expect(runtimeLog).toHaveBeenCalledWith(
      'warn',
      'RuntimeCoordinator',
      'Failed to refresh spaces',
      expect.any(Object)
    );

    const noQc = createCoordinator({ getQueryClient: undefined }).coordinator;
    expect(
      (
        noQc as unknown as {
          clearQueryClient(): void;
        }
      ).clearQueryClient()
    ).toBeUndefined();
  });

  it('falls back to internal logger when runtimeLog dependency is absent', () => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    localStorageMock.setItem('budgero_debug', '1');

    const runtimeLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { coordinator } = createCoordinator({ runtimeLog: undefined });

    (
      coordinator as unknown as {
        log(
          level: 'debug' | 'info' | 'warn' | 'error',
          message: string,
          context?: Record<string, unknown>
        ): void;
      }
    ).log('info', 'fallback-log', { ok: true });
    expect(runtimeLogSpy).toHaveBeenCalled();
  });

  describe('deleting a workspace', () => {
    function space(id: string) {
      return {
        space_id: id,
        display_name: id,
        owner_user_id: 'u1',
        role: 'owner',
        invitation_status: 'accepted',
        encrypted_space_key: '',
        created_at: '2024-01-01',
      };
    }

    type TestContext = {
      spaceId: string;
      db: { close(): void };
      sync: { destroy(): void };
      dbSync: { destroy(): void };
      offlineQueue: { getQueue(): Promise<{ id: string }[]> };
    };

    function activeContext(coordinator: RuntimeCoordinator): TestContext | null {
      return (
        coordinator as unknown as { session: { getContext(): TestContext | null } }
      ).session.getContext();
    }

    function uploadTimerOf(ctx: TestContext): unknown {
      return (ctx.dbSync as unknown as { uploadTimer: unknown }).uploadTimer;
    }

    async function initWith(spaces: ReturnType<typeof space>[]) {
      vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
      vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
      vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);
      const listSpaces = vi.fn(async () => spaces);
      const created = createCoordinator({
        listSpaces,
        getProfile: vi.fn(async () => ({ primary_space_id: spaces[0]!.space_id })),
      });
      await created.coordinator.init({
        masterPassword: 'master',
        queryClient: created.queryClient,
      });
      return { ...created, listSpaces };
    }

    it('closes the deleted active (only) workspace, and the empty refresh after it is quiet', async () => {
      const { coordinator, deps, queryClient, listSpaces } = await initWith([space('only')]);
      await coordinator.executeMutation({ op: 'budgets.create', payload: { budget_id: 1 } });
      coordinator.scheduleSnapshotUpload();

      const ctx = activeContext(coordinator)!;
      expect(ctx.spaceId).toBe('only');
      expect(await ctx.offlineQueue.getQueue()).not.toHaveLength(0);
      expect(uploadTimerOf(ctx)).not.toBeNull();
      const syncDestroy = vi.spyOn(ctx.sync, 'destroy');
      const dbClose = vi.spyOn(ctx.db, 'close');
      queryClient.clear.mockClear();

      // The server deleted it; it was the account's only workspace.
      listSpaces.mockResolvedValue([]);
      await coordinator.forgetDeletedSpace('only');

      expect(coordinator.getActiveSpaceId()).toBeNull();
      expect(coordinator.getDatabase()).toBeNull();
      expect(activeContext(coordinator)).toBeNull();
      expect(syncDestroy).toHaveBeenCalled();
      expect(dbClose).toHaveBeenCalled();
      expect(uploadTimerOf(ctx)).toBeNull();
      expect(await ctx.offlineQueue.getQueue()).toHaveLength(0);
      expect(queryClient.clear).toHaveBeenCalled();
      expect(coordinator.spaceRegistry.listSpaces()).toEqual([]);
      expect(coordinator.getSpacePassphrase('only')).toBeNull();
      expect(localStorageMock.getItem(ACTIVE_SPACE_STORAGE)).toBeNull();

      await expect(coordinator.refreshSpaces()).resolves.toBeUndefined();
      expect(deps.runtimeLog).not.toHaveBeenCalledWith(
        'warn',
        'RuntimeCoordinator',
        'Failed to refresh spaces',
        expect.anything()
      );
      expect(coordinator.state).toBe('Ready');
      expect(coordinator.getActiveSpaceId()).toBeNull();

      coordinator.destroy();
    });

    it('opens a workspace created afterwards with nothing left from the deleted one', async () => {
      const { coordinator, deps, listSpaces } = await initWith([space('only')]);
      await coordinator.executeMutation({ op: 'budgets.create', payload: { budget_id: 1 } });
      const oldCtx = activeContext(coordinator)!;
      const oldDb = coordinator.getDatabase();

      listSpaces.mockResolvedValue([]);
      await coordinator.forgetDeletedSpace('only');
      await coordinator.refreshSpaces();

      // The user creates a new workspace; the refresh opens it.
      listSpaces.mockResolvedValue([space('fresh')]);
      await coordinator.refreshSpaces();

      const ctx = activeContext(coordinator)!;
      expect(coordinator.getActiveSpaceId()).toBe('fresh');
      expect(ctx).not.toBe(oldCtx);
      expect(coordinator.getDatabase()).not.toBe(oldDb);
      expect(deps.createDatabase).toHaveBeenLastCalledWith(
        undefined,
        expect.objectContaining({ path: 'space_fresh_sas.db' })
      );
      expect(await ctx.offlineQueue.getQueue()).toHaveLength(0);
      // The deleted workspace's undeliverable queue went with it.
      expect(await oldCtx.offlineQueue.getQueue()).toHaveLength(0);
      expect(coordinator.spaceRegistry.listSpaces().map((s) => s.space_id)).toEqual(['fresh']);
      expect(coordinator.state).toBe('Ready');

      const result = await coordinator.executeMutation({
        op: 'budgets.create',
        payload: { budget_id: 2 },
      });
      expect(result.queued || result.synced).toBe(true);
      const queued = (await ctx.offlineQueue.getQueue()) as { spaceId?: string }[];
      expect(queued).toHaveLength(1);
      expect(queued[0]!.spaceId).toBe('fresh');

      coordinator.destroy();
    });

    it('leaves the session alone when the deleted workspace is not the active one', async () => {
      const { coordinator } = await initWith([space('a'), space('b')]);
      const ctx = activeContext(coordinator)!;
      expect(ctx.spaceId).toBe('a');
      const syncDestroy = vi.spyOn(ctx.sync, 'destroy');

      await coordinator.forgetDeletedSpace('b');

      expect(coordinator.getActiveSpaceId()).toBe('a');
      expect(activeContext(coordinator)).toBe(ctx);
      expect(syncDestroy).not.toHaveBeenCalled();
      expect(coordinator.spaceRegistry.listSpaces().map((s) => s.space_id)).toEqual(['a', 'b']);
      expect(coordinator.getSpacePassphrase('b')).toBeTruthy();

      coordinator.destroy();
    });

    it('an empty refresh without a delete still prunes and closes nothing', async () => {
      const { coordinator, listSpaces } = await initWith([space('a'), space('b')]);
      const ctx = activeContext(coordinator)!;
      const syncDestroy = vi.spyOn(ctx.sync, 'destroy');

      // e.g. a lapsed subscription: the server lists nothing for now.
      listSpaces.mockResolvedValue([]);
      await expect(coordinator.refreshSpaces()).resolves.toBeUndefined();

      expect(coordinator.getActiveSpaceId()).toBe('a');
      expect(activeContext(coordinator)).toBe(ctx);
      expect(syncDestroy).not.toHaveBeenCalled();
      expect(coordinator.spaceRegistry.listSpaces().map((s) => s.space_id)).toEqual(['a', 'b']);
      expect(coordinator.getSpacePassphrase('a')).toBeTruthy();
      expect(coordinator.getSpacePassphrase('b')).toBeTruthy();

      coordinator.destroy();
    });
  });
});
