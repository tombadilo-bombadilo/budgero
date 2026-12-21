/**
 * Remote apply failure hooks: skip list, failed/quarantined/succeeded
 * notifications, seeded failure map. Without the hooks the live path keeps
 * today's behaviour (warn log only).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncTransport } from './sync-transport';
import { createStorageMock } from '../__tests__/storage-mock';
import type { SyncTransportDeps } from '../types';

/** Test stand-in for an encrypted mutation payload: the test decryptor JSON-parses it. */
function enc(payload: { v?: number; op: string; args: unknown }): string {
  return JSON.stringify(payload);
}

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

  constructor(readonly url: string) {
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

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const boom = new Error('domain apply failed');

describe('SyncTransport — remote apply failure hooks', () => {
  const localStorageMock = createStorageMock();

  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    FakeWebSocket.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorageMock.clear();
  });

  function device(extra: Partial<SyncTransportDeps> = {}, failIds: string[] = []) {
    const onRemoteMutation = vi.fn(async (_op: string, _args: unknown, id: string) => {
      if (failIds.includes(id)) throw boom;
    });
    const decryptPayload = vi.fn(async () => ({ v: 2, op: 'transactions.add', args: {} }));
    const onCatchUpUnsafe = vi.fn(async () => undefined);
    const transport = new SyncTransport('space_1', {
      getToken: async () => 'token',
      onConnectionChange: () => undefined,
      encryptPayload: async () => 'encrypted',
      decryptPayload,
      onRemoteMutation,
      onCatchUpUnsafe,
      persistLocalDatabase: async () => true,
      getWebSocketUrl: () => 'ws://example/ws',
      subscribeNetworkStatus: () => () => undefined,
      ...extra,
    });
    const internals = transport as unknown as {
      catchUpApplyFailures: Map<string, { version: number; precedingVersion: number }>;
      handleCatchUpUnsafe(reason: string): Promise<void>;
      decodeMutationPayload(payload: unknown): Promise<unknown>;
    };
    return { transport, internals, onRemoteMutation, decryptPayload, onCatchUpUnsafe };
  }

  /** Open and settle the initial catch-up; live frames are buffered until it ends. */
  async function open(
    transport: SyncTransport,
    initialPage: unknown[] = []
  ): Promise<FakeWebSocket> {
    await transport.connect();
    const ws = FakeWebSocket.instances.at(-1)!;
    ws.emitOpen();
    await settle();
    ws.emitMessage({ type: 'catch_up_response', mutations: initialPage, hasMore: false });
    await settle();
    return ws;
  }

  it('a key in skipMutationKeys is skipped before decryptPayload is called and the cursor advances', async () => {
    const d = device({ skipMutationKeys: () => new Set(['m1', 'm2']) });
    const decode = vi.spyOn(d.internals, 'decodeMutationPayload');
    // catch-up path, encrypted (corrupted) payload
    const ws = await open(d.transport, [{ id: 'm1', version: 1, encryptedPayload: 'garbage' }]);
    expect(d.transport.getLocalVersion()).toBe(1);

    // live path
    ws.emitMessage({
      type: 'mutation_applied',
      mutationId: 'm2',
      version: 2,
      payload: { encryptedPayload: 'garbage' },
    });
    await settle();

    expect(decode).not.toHaveBeenCalled();
    expect(d.decryptPayload).not.toHaveBeenCalled();
    expect(d.onRemoteMutation).not.toHaveBeenCalled();
    expect(d.transport.getLocalVersion()).toBe(2);
  });

  it('live apply failure: first ⇒ onRemoteApplyFailed(willQuarantine=false) then handleCatchUpUnsafe(apply_failed); second at the same precedingVersion ⇒ willQuarantine=true then onQuarantined', async () => {
    const calls: string[] = [];
    const onRemoteApplyFailed = vi.fn(
      async (_m: unknown, _e: unknown, _p: string, _pv: number, wq: boolean) => {
        calls.push(`failed:${wq}`);
      }
    );
    const onQuarantined = vi.fn(() => {
      calls.push('quarantined');
    });
    const d = device({ onRemoteApplyFailed, onQuarantined }, ['m1']);
    const unsafe = vi
      .spyOn(d.internals, 'handleCatchUpUnsafe')
      .mockImplementation(async (reason) => {
        calls.push(`unsafe:${reason}`);
      });
    const ws = await open(d.transport);
    const frame = {
      type: 'mutation_applied',
      mutationId: 'm1',
      version: 1,
      payload: { encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    };

    ws.emitMessage(frame);
    await settle();
    expect(onRemoteApplyFailed).toHaveBeenNthCalledWith(
      1,
      { id: 'm1', version: 1, op: 'transactions.add' },
      boom,
      'live',
      0,
      false
    );
    expect(d.internals.catchUpApplyFailures.get('m1')).toEqual({ version: 1, precedingVersion: 0 });
    expect(d.transport.getLocalVersion()).toBe(0);

    ws.emitMessage(frame);
    await settle();
    expect(onRemoteApplyFailed).toHaveBeenLastCalledWith(
      { id: 'm1', version: 1, op: 'transactions.add' },
      boom,
      'live',
      0,
      true
    );
    expect(onQuarantined).toHaveBeenCalledWith({ id: 'm1', version: 1 }, boom);
    expect(calls).toEqual(['failed:false', 'unsafe:apply_failed', 'failed:true', 'quarantined']);
    expect(unsafe).toHaveBeenCalledTimes(1);
    expect(d.transport.getLocalVersion()).toBe(1);
  });

  it('seedCatchUpFailures makes the first observed failure quarantine', async () => {
    const seed = new Map([['m1', { version: 1, precedingVersion: 0 }]]);
    const onRemoteApplyFailed = vi.fn();
    const onQuarantined = vi.fn();
    const d = device({ seedCatchUpFailures: () => seed, onRemoteApplyFailed, onQuarantined }, [
      'm1',
    ]);
    const unsafe = vi.spyOn(d.internals, 'handleCatchUpUnsafe');
    expect(d.internals.catchUpApplyFailures).not.toBe(seed);
    await open(d.transport, [
      { id: 'm1', version: 1, encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    ]);

    expect(onRemoteApplyFailed).toHaveBeenCalledWith(
      { id: 'm1', version: 1, op: 'transactions.add' },
      boom,
      'catch_up',
      0,
      true
    );
    expect(onQuarantined).toHaveBeenCalledTimes(1);
    expect(unsafe).not.toHaveBeenCalled();
    expect(d.transport.getLocalVersion()).toBe(1);
  });

  it('onRemoteApplySucceeded fires with the catchUpFailureKey on success', async () => {
    const onRemoteApplySucceeded = vi.fn();
    const d = device({ onRemoteApplySucceeded });
    const ws = await open(d.transport, [
      { id: 'm1', version: 1, encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
      { version: 2, encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    ]);
    ws.emitMessage({
      type: 'mutation_applied',
      mutationId: 'm3',
      version: 3,
      payload: { encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    });
    await settle();

    expect(onRemoteApplySucceeded.mock.calls).toEqual([['m1'], ['version:2'], ['m3']]);
  });

  it('a throwing onRemoteApplySucceeded never turns an applied catch-up mutation into a failure', async () => {
    const onRemoteApplyFailed = vi.fn();
    const d = device({
      onRemoteApplyFailed,
      onRemoteApplySucceeded: () => {
        throw new Error('observer down');
      },
    });
    const unsafe = vi.spyOn(d.internals, 'handleCatchUpUnsafe');
    await open(d.transport, [
      { id: 'm1', version: 1, encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
      { id: 'm2', version: 2, encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    ]);

    expect(d.onRemoteMutation).toHaveBeenCalledTimes(2);
    expect(onRemoteApplyFailed).not.toHaveBeenCalled();
    expect(unsafe).not.toHaveBeenCalled();
    expect(d.transport.getLocalVersion()).toBe(2);
  });

  it('a throwing onQuarantined does not drop the rest of the catch-up page', async () => {
    const seed = new Map([['m1', { version: 1, precedingVersion: 0 }]]);
    const d = device(
      {
        seedCatchUpFailures: () => seed,
        onRemoteApplyFailed: vi.fn(),
        onQuarantined: () => {
          throw new Error('observer down');
        },
      },
      ['m1']
    );
    await open(d.transport, [
      { id: 'm1', version: 1, encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
      { id: 'm2', version: 2, encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    ]);

    expect(d.onRemoteMutation.mock.calls.map((c) => c[2])).toEqual(['m1', 'm2']);
    expect(d.transport.getLocalVersion()).toBe(2);
  });

  it('a throwing onRemoteApplyFailed aborts the catch-up page: nothing recorded, no fallback, cursor unmoved', async () => {
    const d = device(
      {
        onRemoteApplyFailed: () => {
          throw new Error('caller halts');
        },
      },
      ['m1']
    );
    const unsafe = vi.spyOn(d.internals, 'handleCatchUpUnsafe');
    await open(d.transport, [
      { id: 'm1', version: 1, encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
      { id: 'm2', version: 2, encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    ]);

    expect(d.onRemoteMutation.mock.calls.map((c) => c[2])).toEqual(['m1']);
    expect(d.internals.catchUpApplyFailures.size).toBe(0);
    expect(unsafe).not.toHaveBeenCalled();
    expect(d.transport.getLocalVersion()).toBe(0);
  });

  it('live success on the hook path clears the in-memory failure entry', async () => {
    const seed = new Map([['m1', { version: 1, precedingVersion: 0 }]]);
    const d = device({ seedCatchUpFailures: () => seed, onRemoteApplyFailed: vi.fn() });
    const ws = await open(d.transport);
    ws.emitMessage({
      type: 'mutation_applied',
      mutationId: 'm1',
      version: 1,
      payload: { encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    });
    await settle();

    expect(d.internals.catchUpApplyFailures.has('m1')).toBe(false);
    expect(d.transport.getLocalVersion()).toBe(1);
  });

  it('live failure without a version on the hook path: hook called, nothing recorded, cursor unchanged', async () => {
    const onRemoteApplyFailed = vi.fn();
    const d = device({ onRemoteApplyFailed }, ['m1']);
    const unsafe = vi.spyOn(d.internals, 'handleCatchUpUnsafe');
    const ws = await open(d.transport);
    ws.emitMessage({
      type: 'mutation_applied',
      mutationId: 'm1',
      payload: { encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    });
    await settle();

    expect(onRemoteApplyFailed).toHaveBeenCalledWith(
      { id: 'm1', version: undefined, op: 'transactions.add' },
      boom,
      'live',
      0,
      false
    );
    expect(d.internals.catchUpApplyFailures.size).toBe(0);
    expect(unsafe).not.toHaveBeenCalled();
    expect(d.transport.getLocalVersion()).toBe(0);
  });

  it('without the hooks the web app behaviour is unchanged (live failure does not touch catchUpApplyFailures)', async () => {
    const d = device({}, ['m1']);
    const unsafe = vi.spyOn(d.internals, 'handleCatchUpUnsafe');
    const ws = await open(d.transport);

    ws.emitMessage({
      type: 'mutation_applied',
      mutationId: 'm1',
      version: 1,
      payload: { encryptedPayload: enc({ v: 2, op: 'transactions.add', args: {} }) },
    });
    await settle();

    expect(d.onRemoteMutation).toHaveBeenCalledTimes(1);
    expect(d.internals.catchUpApplyFailures.size).toBe(0);
    expect(unsafe).not.toHaveBeenCalled();
    expect(d.transport.getLocalVersion()).toBe(0);
  });
});
