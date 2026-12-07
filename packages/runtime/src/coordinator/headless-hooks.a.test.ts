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
  dbSync: {
    upload(options?: { outOfBand?: boolean }): Promise<void>;
  };
  offlineQueue: { ackMutation(id: string): Promise<void> };
};

describe('headless hooks (U3a)', () => {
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

  it('allowUpload false ⇒ doUpload returns before db.backup()', async () => {
    const allowUpload = vi.fn(() => false);
    const { coordinator, deps, ctx, ws } = await start({ allowUpload });
    // Out-of-band uploads wait until the open-time catch-up settles.
    ws.emitMessage({ type: 'catch_up_response', mutations: [], hasMore: false });
    await tick();

    await ctx.dbSync.upload({ outOfBand: true });
    expect(allowUpload).toHaveBeenCalled();
    expect(ctx.db.backup).not.toHaveBeenCalled();
    expect(deps.uploadBlob).not.toHaveBeenCalled();

    // Control: the same path does reach backup() when the gate opens.
    allowUpload.mockReturnValue(true);
    await ctx.dbSync.upload({ outOfBand: true });
    expect(ctx.db.backup).toHaveBeenCalledTimes(1);
    expect(deps.uploadBlob).toHaveBeenCalledTimes(1);
    coordinator.destroy();
  });

  it('onMutationAck receives (id, version) and resolves before ackMutation runs', async () => {
    const order: string[] = [];
    const hookDone = deferred();
    const onMutationAck = vi.fn(async () => {
      order.push('hook:start');
      await hookDone.promise;
      order.push('hook:end');
    });
    const { coordinator, ctx, ws } = await start({ onMutationAck });
    const ack = vi.spyOn(ctx.offlineQueue, 'ackMutation').mockImplementation(async () => {
      order.push('ackMutation');
    });

    ws.emitMessage({ type: 'mutation_ack', mutationId: 'm_1', version: 7 });
    await tick();
    expect(onMutationAck).toHaveBeenCalledWith('m_1', 7);
    expect(ack).not.toHaveBeenCalled();

    hookDone.resolve();
    await tick();
    expect(ack).toHaveBeenCalledWith('m_1');
    expect(order).toEqual(['hook:start', 'hook:end', 'ackMutation']);
    coordinator.destroy();
  });

  it('onMutationNacked gets the normalised code', async () => {
    const onMutationNacked = vi.fn();
    const { coordinator, ws } = await start({ onMutationNacked });

    ws.emitMessage({ type: 'mutation_nack', id: 'm_1', code: 'storage_error' });
    ws.emitMessage({ type: 'mutation_nack', id: 'm_2', code: 'something with details' });
    await tick();
    expect(onMutationNacked.mock.calls).toEqual([
      ['m_1', 'storage_error'],
      ['m_2', 'other'],
    ]);
    coordinator.destroy();
  });

  it('receiveIdle is false while a live mutation is buffered behind catch-up', async () => {
    const { coordinator, ctx, ws } = await start();
    // No catch_up_response yet: the open-time catch-up is still running, so a
    // live mutation is buffered rather than handled.
    ws.emitMessage({
      type: 'mutation_applied',
      mutationId: 'remote_1',
      version: 1,
      payload: { encryptedPayload: 'cipher' },
    });
    await tick();
    const buffered = (ctx.sync as unknown as { catchUpMutationBuffer: unknown[] })
      .catchUpMutationBuffer;
    expect(buffered).toHaveLength(1);
    expect(coordinator.getSyncDiagnostics()?.receiveIdle).toBe(false);
    coordinator.destroy();
  });

  it('receiveIdle is false while a receive is in flight', async () => {
    const hookDone = deferred();
    const { coordinator, ws } = await start({ onMutationAck: () => hookDone.promise });
    expect(coordinator.getSyncDiagnostics()?.receiveIdle).toBe(true);

    ws.emitMessage({ type: 'mutation_ack', mutationId: 'm_1', version: 1 });
    await tick();
    expect(coordinator.getSyncDiagnostics()?.receiveIdle).toBe(false);

    hookDone.resolve();
    await tick();
    await tick();
    expect(coordinator.getSyncDiagnostics()?.receiveIdle).toBe(true);
    coordinator.destroy();
  });
});
