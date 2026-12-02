import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeCoordinator } from './runtime-coordinator';
import { createStorageMock } from '../__tests__/storage-mock';
import { FakeIndexedDBFactory } from '../__tests__/indexeddb-mock';
import { masterPasswordStore } from '../key-vault/master-password-store';
import * as crypto from '../crypto';

class FakeWebSocket {
  static OPEN = 1;

  static CONNECTING = 0;

  static CLOSED = 3;

  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;

  onopen: (() => void) | null = null;

  onclose: (() => void) | null = null;

  onerror: (() => void) | null = null;

  onmessage: ((event: { data: string }) => void) | null = null;

  sent: string[] = [];

  constructor(_url: string) {
    FakeWebSocket.instances.push(this);
  }

  emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emitMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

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

type Ctx = {
  db: ReturnType<typeof createDb>;
  dbSync: {
    upload(options?: { outOfBand?: boolean }): Promise<void>;
    downloadAndRestore(): Promise<boolean>;
  };
  sync: {
    handleCatchUpUnsafe(reason: string): Promise<void>;
    isCatchUpInProgress(): boolean;
    destroyed: boolean;
  };
};

describe('RuntimeCoordinator.halt()', () => {
  const localStorageMock = createStorageMock();
  const sessionStorageMock = createStorageMock();

  beforeEach(() => {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
    FakeWebSocket.instances = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    (masterPasswordStore as unknown as { indexedDBStore: unknown }).indexedDBStore = null;
    localStorageMock.clear();
    sessionStorageMock.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function start(overrides?: Partial<ConstructorParameters<typeof RuntimeCoordinator>[0]>) {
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
      createDatabase: vi.fn(async () => createDb()),
      executeOp: vi.fn(async () => ({ ok: true })),
      getUndoSpec: vi.fn(() => undefined),
      getInvalidatesForOp: vi.fn(() => undefined),
      isE2E: true,
      opfsSuffix: '_sas',
      runtimeLog: vi.fn(),
      syncTransportPolicy: {
        getWebSocketUrl: () => 'ws://example/ws',
        subscribeNetworkStatus: () => () => undefined,
      },
      ...overrides,
    };
    const coordinator = new RuntimeCoordinator(deps as never);
    await coordinator.init({ masterPassword: 'master' });
    const ctx = (coordinator as unknown as { session: { getContext(): Ctx } }).session.getContext();
    const ws = FakeWebSocket.instances.at(-1)!;
    ws.emitOpen();
    return { coordinator, deps, ctx, ws };
  }

  it('halt() ⇒ handleCatchUpUnsafe is a no-op and later restores/uploads do nothing', async () => {
    const runtimeLog = vi.fn();
    const { coordinator, deps, ctx } = await start({ runtimeLog });
    const reconnectionStop = vi.spyOn(
      (coordinator as unknown as { reconnection: { stop(): void } }).reconnection,
      'stop'
    );
    const connectivityStop = vi.spyOn(coordinator.connectivity, 'stop');
    const restoreSpy = vi.spyOn(ctx.dbSync, 'downloadAndRestore');

    coordinator.halt('cache unusable');
    expect(ctx.sync.destroyed).toBe(true);
    expect(reconnectionStop).toHaveBeenCalled();
    expect(connectivityStop).toHaveBeenCalled();
    expect(runtimeLog).toHaveBeenCalledWith(
      expect.anything(),
      'RuntimeCoordinator',
      expect.any(String),
      expect.objectContaining({ reason: 'cache unusable' })
    );

    await ctx.sync.handleCatchUpUnsafe('mutation_log_gap');
    expect(restoreSpy).not.toHaveBeenCalled();

    await expect(ctx.dbSync.downloadAndRestore()).resolves.toBe(false);
    await ctx.dbSync.upload({ outOfBand: true });
    expect(deps.downloadBlob).not.toHaveBeenCalled();
    expect(ctx.db.restore).not.toHaveBeenCalled();
    expect(ctx.db.backup).not.toHaveBeenCalled();
    expect(deps.uploadBlob).not.toHaveBeenCalled();
    coordinator.destroy();
  });

  it('halt() clears an armed remote-blob retry so it never fires again', async () => {
    const { coordinator, ws } = await start();
    const internals = coordinator as unknown as {
      remoteBlobRetryTimer: unknown;
      pendingRemoteBlob: unknown;
      drainPendingRemoteBlobOnce(): Promise<void>;
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // An out-of-band blob this device cannot download (downloadBlob → null)
    // leaves the announcement pending and arms the 5.5 s retry.
    ws.emitMessage({ type: 'sync_state_changed', version: 5, out_of_band: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(internals.remoteBlobRetryTimer).not.toBeNull();
    expect(internals.pendingRemoteBlob).not.toBeNull();
    const drain = vi.spyOn(internals, 'drainPendingRemoteBlobOnce');

    coordinator.halt('cache unusable');
    expect(internals.remoteBlobRetryTimer).toBeNull();
    expect(internals.pendingRemoteBlob).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(drain).not.toHaveBeenCalled();
    coordinator.destroy();
  });

  it('halt() during a catch-up: the database stays open for reads', async () => {
    const rows = [{ id: 1, name: 'Groceries' }];
    const db = { ...createDb(), exec: vi.fn(() => rows) };
    const { coordinator, ctx, ws } = await start({ createDatabase: vi.fn(async () => db) });
    // No catch_up_response yet: the open-time catch-up is still running.
    expect(ctx.sync.isCatchUpInProgress()).toBe(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const sockets = FakeWebSocket.instances.length;

    coordinator.halt('cache unusable');
    // The server drops the socket: a live transport would schedule a reconnect.
    ws.close();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(FakeWebSocket.instances).toHaveLength(sockets);
    expect(db.close).not.toHaveBeenCalled();
    expect(ctx.db).toBe(db);
    expect(
      (ctx.db.exec as unknown as (sql: string) => unknown)('SELECT id, name FROM categories')
    ).toEqual(rows);
    expect(db.restore).not.toHaveBeenCalled();
    expect(db.backup).not.toHaveBeenCalled();
    coordinator.destroy();
  });

  it('halt() while a restore is downloading: the blob is never restored', async () => {
    const { coordinator, deps, ctx } = await start();
    vi.spyOn(crypto, 'decryptAndDecompressDatabase').mockResolvedValue({
      decrypted: new Uint8Array([1, 1, 1]),
    } as never);
    const onRestored = vi.spyOn(
      (ctx.dbSync as unknown as { deps: { onDatabaseRestored(v?: number): Promise<void> } }).deps,
      'onDatabaseRestored'
    );
    let respond!: (blob: unknown) => void;
    deps.downloadBlob.mockImplementationOnce(
      () => new Promise((resolve) => (respond = resolve)) as never
    );

    const restoring = ctx.dbSync.downloadAndRestore();
    await vi.waitFor(() => expect(deps.downloadBlob).toHaveBeenCalled());
    coordinator.halt('cache unusable');
    respond({
      data: new Uint8Array([9, 9]),
      headers: new Headers({ 'X-Database-Version': '12', 'X-Mutation-Version': '34' }),
    });

    await expect(restoring).resolves.toBe(false);
    expect(ctx.db.restore).not.toHaveBeenCalled();
    expect(onRestored).not.toHaveBeenCalled();
    coordinator.destroy();
  });

  it('halt() then switchSpace ⇒ the new context never connects, reconnection stays off', async () => {
    const space = (id: string) => ({
      space_id: id,
      display_name: id,
      owner_user_id: 'u1',
      role: 'owner',
      invitation_status: 'accepted',
      encrypted_space_key: '',
      created_at: '2024-01-01',
    });
    const { coordinator } = await start({
      listSpaces: vi.fn(async () => [space('local-core-space'), space('s2')]),
    });
    const internals = coordinator as unknown as { reconnection: { start(): void } };
    const reconnectionStart = vi.spyOn(internals.reconnection, 'start');
    const connectivityStart = vi.spyOn(coordinator.connectivity, 'start');
    const sockets = FakeWebSocket.instances.length;

    coordinator.halt('cache unusable');
    await coordinator.switchSpace('s2');

    expect(coordinator.getActiveSpaceId()).toBe('s2');
    expect(coordinator.getDatabase()).not.toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(sockets);
    expect(reconnectionStart).not.toHaveBeenCalled();
    expect(connectivityStart).not.toHaveBeenCalled();
    coordinator.destroy();
  });

  it('halt() while init is activating ⇒ the context it installs never connects', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const coordinator = new RuntimeCoordinator({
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
      createDatabase: vi.fn(async () => {
        await gate;
        return createDb();
      }),
      executeOp: vi.fn(async () => ({ ok: true })),
      getUndoSpec: vi.fn(() => undefined),
      getInvalidatesForOp: vi.fn(() => undefined),
      isE2E: true,
      opfsSuffix: '_sas',
      runtimeLog: vi.fn(),
      syncTransportPolicy: {
        getWebSocketUrl: () => 'ws://example/ws',
        subscribeNetworkStatus: () => () => undefined,
      },
    } as never);
    const internals = coordinator as unknown as { reconnection: { start(): void } };
    const reconnectionStart = vi.spyOn(internals.reconnection, 'start');
    const connectivityStart = vi.spyOn(coordinator.connectivity, 'start');

    const initializing = coordinator.init({ masterPassword: 'master' });
    await vi.waitFor(() => expect(coordinator.state).toBe('Initializing'));
    coordinator.halt('cache unusable');
    release();
    await initializing;

    expect(coordinator.getDatabase()).not.toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(reconnectionStart).not.toHaveBeenCalled();
    expect(connectivityStart).not.toHaveBeenCalled();
    coordinator.destroy();
  });
});
