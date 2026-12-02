import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeCoordinator } from './runtime-coordinator';
import { createStorageMock } from '../__tests__/storage-mock';
import { FakeIndexedDBFactory } from '../__tests__/indexeddb-mock';
import { masterPasswordStore } from '../key-vault/master-password-store';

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

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

type Ctx = {
  db: ReturnType<typeof createDb>;
  dbSync: { download(): Promise<Uint8Array | null>; downloadAndRestore(): Promise<boolean> };
  sync: { isCatchUpInProgress(): boolean };
};

describe('restore hooks', () => {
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
        getReconnectDelayMs: () => 0,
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

  /** A catch-up page that skips past the cursor ⇒ handleCatchUpUnsafe('mutation_log_gap'). */
  function emitGap(ws: FakeWebSocket): void {
    ws.emitMessage({
      type: 'catch_up_response',
      mutations: [{ id: 'remote_9', version: 9, payload: { encryptedPayload: 'x' } }],
      hasMore: false,
    });
  }

  const snapshot = new Uint8Array([9, 9, 9]);

  it('beforeRestore is awaited between download() and db.restore() with reason catchup_unsafe from onCatchUpUnsafe and out_of_band from downloadLatest', async () => {
    const order: string[] = [];
    const gate = deferred();
    const beforeRestore = vi.fn(async (info: { reason?: string }) => {
      order.push(`before:${info.reason}:start`);
      await gate.promise;
      order.push(`before:${info.reason}:end`);
    });
    const { coordinator, ctx, ws } = await start({ beforeRestore });
    vi.spyOn(ctx.dbSync, 'download').mockImplementation(async () => {
      order.push('download');
      return snapshot;
    });
    ctx.db.restore.mockImplementation(async () => {
      order.push('restore');
    });

    emitGap(ws);
    await tick();
    expect(order).toEqual(['download', 'before:catchup_unsafe:start']);
    expect(ctx.db.restore).not.toHaveBeenCalled();
    gate.resolve();
    await tick();
    await tick();
    expect(order).toEqual([
      'download',
      'before:catchup_unsafe:start',
      'before:catchup_unsafe:end',
      'restore',
    ]);

    order.length = 0;
    // downloadLatest is rate-limited to one run per 5 s; init already ran one.
    (coordinator as unknown as { lastSnapshotDownloadAt: number }).lastSnapshotDownloadAt = 0;
    await coordinator.downloadLatest();
    expect(order).toEqual([
      'download',
      'before:out_of_band:start',
      'before:out_of_band:end',
      'restore',
    ]);

    // Other callers pass no reason.
    order.length = 0;
    await ctx.dbSync.downloadAndRestore();
    expect(beforeRestore).toHaveBeenLastCalledWith({ reason: undefined });
    coordinator.destroy();
  });

  it('beforeRestore not called when download() returns null', async () => {
    const beforeRestore = vi.fn(async () => undefined);
    const { coordinator, ctx } = await start({ beforeRestore });
    const download = vi.spyOn(ctx.dbSync, 'download').mockResolvedValue(null);

    await expect(ctx.dbSync.downloadAndRestore()).resolves.toBe(false);
    expect(download).toHaveBeenCalled();
    expect(beforeRestore).not.toHaveBeenCalled();
    expect(ctx.db.restore).not.toHaveBeenCalled();
    coordinator.destroy();
  });

  it('onRestoreCompleted fires only when onCatchUpUnsafe returns normally', async () => {
    const onRestoreCompleted = vi.fn(() => {
      throw new Error('observer boom');
    });
    const { coordinator, ctx, ws } = await start({ onRestoreCompleted });
    vi.spyOn(ctx.dbSync, 'download').mockResolvedValue(snapshot);

    // db.restore() throws ⇒ onCatchUpUnsafe throws, recovery reconnects.
    ctx.db.restore.mockRejectedValueOnce(new Error('restore failed'));
    emitGap(ws);
    await tick();
    await tick();
    expect(ctx.db.restore).toHaveBeenCalledTimes(1);
    expect(onRestoreCompleted).not.toHaveBeenCalled();

    // Next connection: the same fallback succeeds ⇒ fires once, and a
    // throwing observer does not break recovery (the socket is recycled).
    await tick();
    const next = FakeWebSocket.instances.at(-1)!;
    expect(next).not.toBe(ws);
    next.emitOpen();
    emitGap(next);
    await tick();
    await tick();
    expect(ctx.db.restore).toHaveBeenCalledTimes(2);
    expect(onRestoreCompleted).toHaveBeenCalledTimes(1);
    expect(next.readyState).toBe(FakeWebSocket.CLOSED);
    coordinator.destroy();
  });

  it('onRestoreCompleted throwing is only logged: the restore still counts as completed', async () => {
    const onRestoreCompleted = vi.fn(() => {
      throw new Error('observer boom');
    });
    const { coordinator, deps, ctx, ws } = await start({ onRestoreCompleted });
    vi.spyOn(ctx.dbSync, 'download').mockResolvedValue(snapshot);

    emitGap(ws);
    await tick();
    await tick();
    expect(ctx.db.restore).toHaveBeenCalledTimes(1);
    expect(onRestoreCompleted).toHaveBeenCalledTimes(1);
    const messages = deps.runtimeLog.mock.calls.map((call: unknown[]) => call[2]);
    expect(messages).toContain('observer_hook_failed');
    expect(messages).not.toContain('Catch-up snapshot recovery failed');
    coordinator.destroy();
  });

  it('halt() raised inside beforeRestore prevents db.restore()', async () => {
    let coordinator!: RuntimeCoordinator;
    const beforeRestore = vi.fn(async () => {
      coordinator.halt('cache unusable');
    });
    const started = await start({ beforeRestore });
    coordinator = started.coordinator;
    vi.spyOn(started.ctx.dbSync, 'download').mockResolvedValue(snapshot);

    await expect(started.ctx.dbSync.downloadAndRestore()).resolves.toBe(false);
    expect(beforeRestore).toHaveBeenCalledTimes(1);
    expect(started.ctx.db.restore).not.toHaveBeenCalled();
    coordinator.destroy();
  });

  it('settledAfterRestore resolves at catch-up completion of the next connection and not at handleCatchUpUnsafe catchUpInProgress=false', async () => {
    const { coordinator, ctx, ws } = await start();
    vi.spyOn(ctx.dbSync, 'download').mockResolvedValue(snapshot);
    // The first connection's catch-up completes before any restore.
    ws.emitMessage({ type: 'catch_up_response', mutations: [], hasMore: false });
    await tick();
    let before = false;
    void coordinator.settledAfterRestore().then(() => {
      before = true;
    });
    await tick();
    expect(before).toBe(true);

    emitGap(ws);
    await tick();
    await tick();
    expect(ctx.db.restore).toHaveBeenCalledTimes(1);
    expect(ctx.sync.isCatchUpInProgress()).toBe(false);
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);

    // Called between the restore and the reconnect: must wait for the NEXT one.
    let settled = false;
    void coordinator.settledAfterRestore().then(() => {
      settled = true;
    });
    await tick();
    expect(settled).toBe(false);

    await tick();
    const next = FakeWebSocket.instances.at(-1)!;
    expect(next).not.toBe(ws);
    next.emitOpen();
    await tick();
    expect(settled).toBe(false);

    next.emitMessage({ type: 'catch_up_response', mutations: [], hasMore: false });
    await tick();
    await tick();
    expect(settled).toBe(true);

    // An out-of-band restore pulls its tail on the SAME socket: that catch-up
    // completion is not "the connection opened after the restore".
    (coordinator as unknown as { lastSnapshotDownloadAt: number }).lastSnapshotDownloadAt = 0;
    await coordinator.downloadLatest();
    let afterOutOfBand = false;
    void coordinator.settledAfterRestore().then(() => {
      afterOutOfBand = true;
    });
    next.emitMessage({ type: 'catch_up_response', mutations: [], hasMore: false });
    await tick();
    await tick();
    expect(afterOutOfBand).toBe(false);
    coordinator.destroy();
  });
});
