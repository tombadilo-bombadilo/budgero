import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MutationEncryption, compressAndEncryptDatabase, encodeSpaceKey } from '@budgero/runtime';
import { getRuntime } from '@budgero/ops/runtime';
import { executeMutationOp } from '@budgero/ops';
import { StateMachine } from '../src/state.js';
import { Mutex } from '../src/locks.js';
import { Quarantine } from '../src/platform/quarantine.js';
import { installLocalStorageShim } from '../src/platform/storage.js';
import { createHeadlessDatabase, resetLoaderError } from '../src/platform/database.js';
import { AuthFailure, ServerFailure, TransportFailure } from '../src/platform/http.js';
import { buildCoordinator, type CoordinatorHttp } from '../src/runtime/coordinator.js';
import { rebuild as realRebuild } from '../src/rebuild.js';
import { configureCrashPoints } from '../src/crash-points.js';
import { servicesFor } from '../src/platform/services.js';
import { readExitInfo } from '../src/exit-info.js';
import { Ledger } from '../src/platform/ledger.js';
import { OutboxStorage } from '../src/platform/queue-storage.js';
import { SendWindow, type NackStatus } from '../src/writes/send-window.js';
import { entry, record } from './api-fixture.js';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  static OPEN = 1;

  static CONNECTING = 0;

  static CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;

  onopen: (() => void) | null = null;

  onclose: (() => void) | null = null;

  onerror: (() => void) | null = null;

  onmessage: ((e: { data: string }) => void) | null = null;

  sent: string[] = [];

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

const SPACE = 'space-1';
const KEY = new Uint8Array(32).fill(7);

/** A mutation of another device, encrypted with the space key as the runtime does. */
async function peerMutation(
  id: string,
  version: number,
  op: string,
  args: Record<string, unknown>
): Promise<{ id: string; version: number; encryptedPayload: string }> {
  const encryption = await MutationEncryption.fromSpaceKey(KEY);
  return { id, version, encryptedPayload: await encryption.encryptMutation({ v: 2, op, args }) };
}

let dir: string;
let built: ReturnType<typeof buildCoordinator> | undefined;
let settle: (() => Promise<unknown>)[] = [];

beforeEach(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  installLocalStorageShim();
  resetLoaderError(); // module-level: a captured error must not leak into the next test
  dir = await mkdtemp(join(tmpdir(), 'bh-coord-'));
});
afterEach(async () => {
  built?.coordinator.destroy();
  built = undefined;
  await Promise.allSettled(settle.map((f) => f())); // fire-and-forget writes land before the dir goes
  settle = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

let blob: Uint8Array | undefined;
async function encryptedBlob(): Promise<Uint8Array> {
  if (!blob) {
    const db = await createHeadlessDatabase();
    blob = (await compressAndEncryptDatabase(await db.backup(), encodeSpaceKey(KEY))).encrypted;
  }
  return blob;
}

interface Script {
  realRebuild?: boolean;
  blob?: boolean;
  bound?: { present: boolean; value?: number };
  state?: { version: number; mutation_version?: number };
  spaceId?: string;
  listSpaces?: () => Promise<unknown[]>;
  writes?: { window: SendWindow; ledger: Ledger; status: NackStatus };
}

async function setup(script: Script = {}) {
  const sm = new StateMachine();
  sm.set('bootstrapping');
  const quarantine = new Quarantine(dir);
  const outbox = new OutboxStorage(dir, { onEnqueued() {}, onDequeued() {}, onClear() {} });
  settle.push(
    () => quarantine.settled(),
    () => outbox.chain.settled()
  );
  const data = script.blob ? await encryptedBlob() : undefined;
  const http: CoordinatorHttp = {
    getDatabaseState: vi.fn(async () => script.state ?? null),
    downloadBlob: vi.fn(async () =>
      data ? { data, headers: new Headers({ 'X-Database-Version': '1' }) } : null
    ),
    listSpaces: script.listSpaces
      ? (vi.fn(script.listSpaces) as never)
      : vi.fn(async () => [
          {
            space_id: SPACE,
            display_name: 'S',
            owner_user_id: 'u1',
            role: 'owner',
            invitation_status: 'accepted',
            encrypted_space_key: '',
            created_at: '2024-01-01',
          },
        ]),
    getProfile: vi.fn(async () => ({ primary_space_id: SPACE })),
    checkApiHealth: vi.fn(async () => true),
    lastBlobBound: () => script.bound ?? { present: false },
    lastDatabaseState: () => script.state,
  };
  const rebuild = vi.fn(() => new Promise<never>(() => {}));
  built = buildCoordinator({
    dir,
    baseUrl: 'http://budgero.test',
    spaceId: script.spaceId ?? SPACE,
    spaceKey: KEY,
    sm,
    applyPhaseLock: new Mutex(),
    http,
    getToken: async () => 'tok',
    outbox,
    writes: script.writes,
    quarantine,
    chains: [],
    startedAt: Date.now(),
    rebuild: script.realRebuild ? realRebuild : rebuild,
  });
  return { sm, quarantine, http, rebuild, ...built };
}

describe('coordinator deps (static)', () => {
  it('durable outbox as queueStorage, allowUpload() === false, uploadBlob rejects, recentDownloadWindowMs === MAX_SAFE_INTEGER', async () => {
    const { deps } = await setup();
    expect(deps.queueStorage).toBeInstanceOf(OutboxStorage);
    expect(deps.allowUpload!()).toBe(false);
    expect(deps.onMutationNacked).toBeTypeOf('function');
    await expect(deps.uploadBlob(SPACE, new Uint8Array(), 1, 1)).rejects.toThrow();
    expect(deps.reconnectionPolicy?.recentDownloadWindowMs).toBe(Number.MAX_SAFE_INTEGER);
    expect(await deps.hasLocalDatabase!('x')).toBe(false);
    expect(deps.syncTransportPolicy!.getWebSocketUrl!(SPACE, 'tok')).toMatch(
      /^ws:\/\/budgero\.test\/ws\/sync\?token=tok&space_id=space-1/
    );
  });

  it('crash points snapshot_download and create_database fire inside the deps', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const { deps } = await setup();
    try {
      configureCrashPoints({ dir, point: 'snapshot_download' });
      await deps.downloadBlob(SPACE);
      expect(exit).toHaveBeenLastCalledWith(137);
      expect(readExitInfo(dir)?.reason).toBe('crash_at:snapshot_download');
      configureCrashPoints({ dir, point: 'create_database' });
      await deps.createDatabase(undefined, {});
      expect(readExitInfo(dir)?.reason).toBe('crash_at:create_database');
      expect(exit).toHaveBeenCalledTimes(2);
    } finally {
      configureCrashPoints({ dir });
    }
  });

  it('createDatabase ignores localPersistence and returns an in-memory db', async () => {
    const { deps } = await setup();
    const db = await deps.createDatabase(undefined, { path: 'x.db' });
    expect(await db.forceSave!()).toBe(true);
  });
});

describe('onSpaceActivated', () => {
  it("activation with path 'local' ⇒ halt bootstrap_failed:download", async () => {
    const { deps, sm } = await setup();
    deps.onSpaceActivated!({ ok: true, path: 'local', durationMs: 0 });
    expect(sm.haltReason).toBe('bootstrap_failed:download');
  });

  it('ok=false with a decryption error ⇒ halt bootstrap_failed:decrypt', async () => {
    const { deps, sm } = await setup();
    deps.onSpaceActivated!({
      ok: false,
      path: 'fresh',
      durationMs: 0,
      error: new Error('Decryption failed: invalid password or corrupted data'),
    });
    expect(sm.haltReason).toBe('bootstrap_failed:decrypt');
  });

  it('download fallback: transport ⇒ exit 78, server ⇒ halt download, 401 ⇒ auth_failed', async () => {
    let t = await setup();
    t.deps.onSpaceActivated!({
      ok: true,
      path: 'local_after_download_failure',
      durationMs: 0,
      fallbackError: new TransportFailure('ECONNREFUSED'),
    });
    expect(t.sm.scheduled).toEqual({ code: 78, reason: 'retry_bootstrap' });
    expect(t.sm.haltReason).toBeUndefined();
    expect(t.rebuild).toHaveBeenCalledTimes(1);
    t.coordinator.destroy();
    t = await setup();
    t.deps.onSpaceActivated!({
      ok: true,
      path: 'local_after_download_failure',
      durationMs: 0,
      fallbackError: new ServerFailure(400, 'bad'),
    });
    expect(t.sm.haltReason).toBe('bootstrap_failed:download');
    t.coordinator.destroy();
    t = await setup();
    t.deps.onSpaceActivated!({
      ok: true,
      path: 'local_after_download_failure',
      durationMs: 0,
      fallbackError: new AuthFailure(),
    });
    expect(t.sm.haltReason).toBe('auth_failed');
  });

  it('a swallowed migration failure ⇒ halt bootstrap_failed:migrations', async () => {
    const { deps, sm } = await setup();
    const boom = new Error('boom');
    expect(() =>
      deps.migrationRunner!.runMigrations({
        exec: () => {
          throw boom;
        },
        prepare: () => {
          throw boom;
        },
      } as never)
    ).toThrow();
    deps.onSpaceActivated!({ ok: true, path: 'server_snapshot', durationMs: 0 });
    expect(sm.haltReason).toBe('bootstrap_failed:migrations');
  });

  it('halt hooks: format_too_new, unknown_op, key_changed, password_changed', async () => {
    const cases: [(d: ReturnType<typeof buildCoordinator>) => void, string][] = [
      [(b) => b.deps.syncTransportPolicy!.onFormatTooNew!(SPACE, 9), 'format_too_new'],
      [(b) => b.deps.syncTransportPolicy!.onUnknownOpCode!(SPACE, 'x.y'), 'unknown_op'],
      [(b) => b.deps.syncTransportPolicy!.onEncryptionKeyChanged!(SPACE, 2), 'key_changed'],
      [(b) => b.deps.syncTransportPolicy!.setPasswordChangedReason!(), 'password_changed'],
      [(b) => b.deps.syncTransportPolicy!.reloadApp!(), 'password_changed'],
    ];
    for (const [fire, reason] of cases) {
      const t = await setup();
      fire(t);
      expect(t.sm.haltReason).toBe(reason);
      t.coordinator.destroy();
    }
  });
});

describe('durable write failures inside hooks ⇒ halt durable_write_failed', () => {
  it('quarantine starts a real rebuild; quarantine.json write fails ⇒ halted, process.exit never called', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const t = await setup({ realRebuild: true });
    let fail!: (e: Error) => void;
    vi.spyOn(t.quarantine, 'upsert').mockImplementation(
      () =>
        new Promise<void>((_r, rej) => {
          fail = rej;
        })
    );
    t.deps.onQuarantined!({ id: 'r1', version: 9 }, new Error('apply boom'));
    expect(t.sm.scheduled).toEqual({ code: 77, reason: 'quarantine' });
    fail(new Error('EIO'));
    await vi.waitFor(() => expect(t.sm.haltReason).toBe('durable_write_failed'));
    await new Promise((r) => setTimeout(r, 20));
    expect(exit).not.toHaveBeenCalled();
  });

  it('onRemoteApplySucceeded: failures.remove fails ⇒ halt', async () => {
    const t = await setup();
    vi.spyOn(t.quarantine.failures, 'remove').mockRejectedValue(new Error('ENOSPC'));
    t.deps.onRemoteApplySucceeded!('r1');
    await vi.waitFor(() => expect(t.sm.haltReason).toBe('durable_write_failed'));
  });

  it('activation: recomputeCovered write fails ⇒ halt', async () => {
    const t = await setup();
    vi.spyOn(t.quarantine, 'recomputeCovered').mockRejectedValue(new Error('EIO'));
    t.deps.onSpaceActivated!({ ok: true, path: 'fresh', durationMs: 0 });
    await vi.waitFor(() => expect(t.sm.haltReason).toBe('durable_write_failed'));
  });

  it('activation: failures.pruneUpTo write fails ⇒ halt', async () => {
    const t = await setup({ bound: { present: true, value: 3 } });
    vi.spyOn(t.quarantine.failures, 'pruneUpTo').mockRejectedValue(new Error('EIO'));
    t.deps.onSpaceActivated!({ ok: true, path: 'server_snapshot', durationMs: 0 });
    await vi.waitFor(() => expect(t.sm.haltReason).toBe('durable_write_failed'));
  });
});

describe('bootstrap failures before activation (I1)', () => {
  const logged = () =>
    (process.stdout.write as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((c) => String(c[0]))
      .join('');

  it('wrong spaceId (not in the accepted list) ⇒ halt access_denied, error logged', async () => {
    const t = await setup({ spaceId: 'space-not-mine' });
    await t.activate();
    expect(t.sm.haltReason).toBe('access_denied');
    expect(t.sm.scheduled).toBeNull();
    expect(logged()).toContain('NoWorkspaceToActivateError');
    expect(logged()).toContain('No workspace available to activate');
  });

  it('no accepted space at all ⇒ halt access_denied', async () => {
    const t = await setup({ listSpaces: async () => [] });
    await t.activate();
    expect(t.sm.haltReason).toBe('access_denied');
  });

  it('ExternalKeyMismatchError ⇒ halt access_denied', async () => {
    const { ExternalKeyMismatchError } = await import('@budgero/runtime');
    const t = await setup();
    t.deps.onSpaceActivated!({
      ok: true,
      path: 'local_after_download_failure',
      durationMs: 0,
      fallbackError: new ExternalKeyMismatchError('a', 'b'),
    });
    expect(t.sm.haltReason).toBe('access_denied');
  });

  it('listSpaces transport failure with no cache ⇒ exit 78 (offline error), logged', async () => {
    const t = await setup({
      listSpaces: async () => {
        throw new TransportFailure('ECONNREFUSED');
      },
    });
    await t.activate();
    expect(t.sm.haltReason).toBeUndefined();
    expect(t.sm.scheduled).toEqual({ code: 78, reason: 'retry_bootstrap' });
    expect(logged()).toContain('WorkspacesOfflineError');
  });

  it('a TransportFailure wrapped in a cause ⇒ transport; an AuthFailure in a cause ⇒ auth_failed', async () => {
    let t = await setup();
    t.deps.onSpaceActivated!({
      ok: true,
      path: 'local_after_download_failure',
      durationMs: 0,
      fallbackError: new Error('wrapped', { cause: new TransportFailure('x') }),
    });
    expect(t.sm.scheduled?.code).toBe(78);
    t.coordinator.destroy();
    t = await setup();
    t.deps.onSpaceActivated!({
      ok: true,
      path: 'local_after_download_failure',
      durationMs: 0,
      fallbackError: new Error('wrapped', { cause: new AuthFailure() }),
    });
    expect(t.sm.haltReason).toBe('auth_failed');
  });
});

describe('activation through a real RuntimeCoordinator', () => {
  it('state.mutation_version null ⇒ exit 78 (transport), not unbound_blob', async () => {
    const t = await setup({ state: { version: 1, mutation_version: null as unknown as number } });
    t.deps.onSpaceActivated!({ ok: true, path: 'server_snapshot', durationMs: 0 });
    expect(t.sm.haltReason).toBeUndefined();
    expect(t.sm.scheduled?.code).toBe(78);
  });

  it('blob without bound and state.mutation_version 3 ⇒ halt unbound_blob', async () => {
    const t = await setup({ blob: true, state: { version: 1, mutation_version: 3 } });
    await t.activate();
    expect(t.http.downloadBlob).toHaveBeenCalled();
    expect(t.sm.haltReason).toBe('bootstrap_failed:unbound_blob');
  });

  it('... mutation_version 0 ⇒ no halt, covered recomputed with 0', async () => {
    const t = await setup({ blob: true, state: { version: 1, mutation_version: 0 } });
    await t.quarantine.upsert({
      key: 'q0',
      version: 0,
      error: { name: 'E', message: 'm' },
      at: 'x',
    });
    const recompute = vi.spyOn(t.quarantine, 'recomputeCovered');
    const prune = vi.spyOn(t.quarantine.failures, 'pruneUpTo');
    await t.activate();
    expect(t.sm.haltReason).toBeUndefined();
    expect(t.sm.scheduled).toBeNull();
    expect(recompute).toHaveBeenCalledWith(0);
    expect(prune).toHaveBeenCalledWith(0);
    expect(t.quarantine.entries()[0].covered).toBe(true);
    expect(t.coordinator.getActiveSpaceId()).toBe(SPACE);
  });

  it('... mutation_version missing ⇒ exit 78 scheduled', async () => {
    const t = await setup({ blob: true, state: { version: 1 } });
    await t.activate();
    expect(t.sm.haltReason).toBeUndefined();
    expect(t.sm.scheduled).toEqual({ code: 78, reason: 'unbound_blob_state_unavailable' });
    expect(t.rebuild).toHaveBeenCalledTimes(1);
  });

  it('blob with a bound ⇒ covered recomputed with that bound', async () => {
    const t = await setup({
      blob: true,
      bound: { present: true, value: 12 },
      state: { version: 1, mutation_version: 20 },
    });
    const recompute = vi.spyOn(t.quarantine, 'recomputeCovered');
    await t.activate();
    expect(t.sm.haltReason).toBeUndefined();
    expect(recompute).toHaveBeenCalledWith(12);
  });

  it('after activation the op registry runtime is bound: a peer op applies and shows in the shared services', async () => {
    const t = await setup({
      blob: true,
      bound: { present: true, value: 12 },
      state: { version: 1, mutation_version: 20 },
    });
    await t.activate();
    expect(t.sm.haltReason).toBeUndefined();
    const db = t.coordinator.getDatabase()!;
    const services = servicesFor(db);
    expect(getRuntime()!.services()).toBe(services); // one Services object for ops and REST reads
    const budgetId = await services.budgets.createBudget({
      name: 'B',
      display_currency: 'EUR',
      badge_icon: 'x',
      number_format: 'en-US',
      create_default_categories: false,
    });
    await executeMutationOp('payees.add', { budgetId, name: 'Esselunga' });
    expect(services.payees.getPayeeNames(budgetId)).toContain('Esselunga');
  });

  it('executeMutation: one op ⇒ onPrepared fired, applied, exactly one entry in outbox.json', async () => {
    const t = await setup({
      blob: true,
      bound: { present: true, value: 12 },
      state: { version: 1, mutation_version: 20 },
    });
    await t.activate();
    const services = servicesFor(t.coordinator.getDatabase()!);
    const budgetId = await services.budgets.createBudget({
      name: 'B',
      display_currency: 'EUR',
      badge_icon: 'x',
      number_format: 'en-US',
      create_default_categories: false,
    });
    const onPrepared = vi.fn();
    await t.executeMutation(
      { op: 'payees.add', payload: { budgetId, name: 'Esselunga' }, idempotencyKey: 'hdl_one' },
      onPrepared
    );
    expect(onPrepared).toHaveBeenCalledTimes(1);
    expect(services.payees.getPayeeNames(budgetId)).toContain('Esselunga');
    await vi.waitFor(async () => {
      const outbox = JSON.parse(await readFile(join(dir, 'outbox.json'), 'utf8')) as {
        id: string;
        op: string;
      }[];
      expect(outbox.map((e) => [e.id, e.op])).toEqual([['hdl_one', 'payees.add']]);
    });
  });

  it('a catch-up mutation is recorded in mutation_history under its MutationID (as the app)', async () => {
    const t = await setup({
      blob: true,
      bound: { present: true, value: 12 },
      state: { version: 1, mutation_version: 12 },
    }); // upstream seeds the cursor at the state head
    await t.activate();
    expect(t.sm.haltReason).toBeUndefined();
    const services = servicesFor(t.coordinator.getDatabase()!);
    const budgetId = await services.budgets.createBudget({
      name: 'B',
      display_currency: 'EUR',
      badge_icon: 'x',
      number_format: 'en-US',
      create_default_categories: false,
    });
    const ws = FakeWebSocket.instances.at(-1)!;
    ws.readyState = FakeWebSocket.OPEN;
    ws.onopen?.();
    ws.onmessage?.({
      data: JSON.stringify({
        type: 'catch_up_response',
        spaceId: SPACE,
        mutations: [
          await peerMutation('peer-m-13', 13, 'payees.add', { budgetId, name: 'Esselunga' }),
        ],
        hasMore: false,
        latestVersion: 13,
      }),
    });
    await vi.waitFor(() => expect(services.payees.getPayeeNames(budgetId)).toContain('Esselunga'));
    await vi.waitFor(() =>
      expect(services.mutationHistory.getByMutationId('peer-m-13')).toMatchObject({
        op: 'payees.add',
      })
    );
  });

  it('fresh (blob 404) ⇒ bound undefined even if http still reports an old bound: nothing covered, nothing pruned', async () => {
    const t = await setup({
      bound: { present: true, value: 5 },
      state: { version: 0, mutation_version: 4 },
    });
    const recompute = vi.spyOn(t.quarantine, 'recomputeCovered');
    const prune = vi.spyOn(t.quarantine.failures, 'pruneUpTo');
    await t.activate();
    expect(t.sm.haltReason).toBeUndefined();
    expect(recompute).toHaveBeenCalledWith(undefined);
    expect(prune).not.toHaveBeenCalled();
  });

  it('sync status snapshot_unavailable ⇒ halt restore_failed', async () => {
    const t = await setup();
    await t.activate();
    const events = (t.coordinator as unknown as { events: { emitSyncStatus(s: unknown): void } })
      .events;
    events.emitSyncStatus({
      isSyncing: false,
      lastSyncTime: null,
      syncError: { code: 'snapshot_unavailable', message: 'x' },
    });
    expect(t.sm.haltReason).toBe('restore_failed');
  });
});

describe('read-only client', () => {
  it('read-only client: no upload and no mutation frame after catch-up, restore and reconnect', async () => {
    const t = await setup({
      blob: true,
      bound: { present: true, value: 12 },
      state: { version: 1, mutation_version: 12 },
    });
    const upload = vi.spyOn(t.deps, 'uploadBlob');
    await t.activate();
    const states: string[] = [];
    t.coordinator.onStateChange((s) => states.push(s));
    expect(t.sm.haltReason).toBeUndefined();
    const services = () => servicesFor(t.coordinator.getDatabase()!);
    const budgetId = await services().budgets.createBudget({
      name: 'B',
      display_currency: 'EUR',
      badge_icon: 'x',
      number_format: 'en-US',
      create_default_categories: false,
    });
    const open = (ws: FakeWebSocket) => {
      ws.readyState = FakeWebSocket.OPEN;
      ws.onopen?.();
    };
    const frames = () =>
      FakeWebSocket.instances.flatMap((w) => w.sent.map((s) => JSON.parse(s) as { type: string }));

    // 1. catch-up of remote mutations
    open(FakeWebSocket.instances.at(-1)!);
    FakeWebSocket.instances.at(-1)!.onmessage?.({
      data: JSON.stringify({
        type: 'catch_up_response',
        spaceId: SPACE,
        hasMore: false,
        latestVersion: 14,
        mutations: [
          await peerMutation('peer-13', 13, 'payees.add', { budgetId, name: 'A' }),
          await peerMutation('peer-14', 14, 'payees.add', { budgetId, name: 'B' }),
        ],
      }),
    });
    await vi.waitFor(() => expect(services().payees.getPayeeNames(budgetId)).toContain('B'));

    // 2. out_of_band restore (the 5 s download throttle is reset so it runs now)
    (t.coordinator as unknown as { lastSnapshotDownloadAt: number }).lastSnapshotDownloadAt = 0;
    const downloads = vi.mocked(t.http.downloadBlob).mock.calls.length;
    FakeWebSocket.instances.at(-1)!.onmessage?.({
      data: JSON.stringify({
        type: 'sync_state_changed',
        spaceId: SPACE,
        version: 2,
        out_of_band: true,
      }),
    });
    await vi.waitFor(() =>
      expect(vi.mocked(t.http.downloadBlob).mock.calls.length).toBeGreaterThan(downloads)
    );
    await vi.waitFor(() =>
      expect(t.sm.scheduled).toEqual({ code: 77, reason: 'restore_out_of_band' })
    );

    // 3. reconnect: the socket drops, the transport opens a new one, connectivity goes offline then online
    const before = FakeWebSocket.instances.length;
    FakeWebSocket.instances.at(-1)!.close();
    await t.coordinator.connectivity.probe();
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(before), {
      timeout: 5_000,
    });
    open(FakeWebSocket.instances.at(-1)!);
    await t.coordinator.connectivity.probe();
    await new Promise((r) => setTimeout(r, 200)); // reconnection service: replay + snapshot upload attempt

    // the reconnection pass ran; with no offline queue the queue is always empty, so it never reaches its snapshot upload
    expect(states).toContain('Reconnecting');
    expect(upload).not.toHaveBeenCalled();
    expect(frames().filter((f) => f.type === 'mutation')).toEqual([]);
    expect(frames().some((f) => f.type === 'catch_up_request')).toBe(true);
  }, 15_000);
});

describe('nacks', () => {
  async function nackSetup() {
    const outbox = new OutboxStorage(dir, { onEnqueued() {}, onDequeued() {}, onClear() {} });
    await outbox.save(SPACE, [entry('a'), entry('b')]);
    const ledger = new Ledger(dir, (id) => outbox.currentIds().has(id));
    await ledger.upsert(
      record('k1', [
        { opId: 'a', state: 'queued' },
        { opId: 'b', state: 'queued' },
      ])
    );
    settle.push(() => ledger.chain.settled());
    const window = new SendWindow({ queueOrder: () => outbox.queueOrder(), readOnly: false });
    const status: NackStatus = { last: null, divergent: false };
    const t = await setup({ writes: { window, ledger, status } });
    t.sm.set('live');
    const halt = vi.spyOn(t.coordinator, 'halt');
    const opState = (id: string) => ledger.byOpId(id)?.ops.find((o) => o.opId === id)?.state;
    const haltsLog = () => readFile(join(dir, 'halts.log'), 'utf8').catch(() => '');
    return { ...t, window, status, halt, opState, haltsLog, ledger, outbox };
  }

  it('nack storage_error ⇒ last_nack, state unchanged', async () => {
    const t = await nackSetup();
    t.deps.onMutationNacked!('a', 'storage_error');
    expect(t.status.last).toMatchObject({ id: 'a', code: 'storage_error' });
    expect(t.status.divergent).toBe(false);
    expect(t.sm.state).toBe('live');
    expect(t.opState('a')).toBe('queued');
    expect(t.halt).not.toHaveBeenCalled();
  });

  it('nack invalid ⇒ outbox_blocked, ledger nacked, coordinator halted, no halts.log line', async () => {
    const t = await nackSetup();
    t.deps.onMutationNacked!('a', 'invalid');
    expect(t.sm.state).toBe('outbox_blocked');
    expect(t.sm.reason).toBe('nack_blocked');
    expect(t.sm.haltReason).toBeUndefined();
    expect(t.halt).toHaveBeenCalledWith('nack_blocked');
    expect(t.opState('a')).toBe('nacked');
    expect(t.status).toMatchObject({ divergent: true, last: { id: 'a', code: 'invalid' } });
    await t.ledger.chain.settled();
    expect(await t.haltsLog()).toBe('');
  });

  it('empty-id invalid with one outstanding frame ⇒ blocks that id', async () => {
    const t = await nackSetup();
    expect(t.window.onFrameOut({ type: 'mutation', id: 'a' } as never)).toBe('send');
    t.deps.onMutationNacked!('', 'invalid');
    expect(t.sm.state).toBe('outbox_blocked');
    expect(t.opState('a')).toBe('nacked');
    expect(t.status.last).toMatchObject({ id: 'a', code: 'invalid' });
  });

  it('empty-id invalid with none outstanding ⇒ last_nack only', async () => {
    const t = await nackSetup();
    t.deps.onMutationNacked!('', 'invalid');
    expect(t.sm.state).toBe('live');
    expect(t.status).toMatchObject({ divergent: false, last: { id: '', code: 'invalid' } });
    expect(t.halt).not.toHaveBeenCalled();
  });

  it('format_too_new ⇒ halt version_mismatch, entry kept', async () => {
    const t = await nackSetup();
    t.deps.onMutationNacked!('a', 'format_too_new');
    expect(t.sm.haltReason).toBe('version_mismatch');
    expect(t.opState('a')).toBe('queued');
    expect(t.outbox.currentIds().has('a')).toBe(true);
    await vi.waitFor(async () => expect(await t.haltsLog()).toContain('version_mismatch'));
  });
});
