import {
  IndexedDBQueueStorage,
  InMemoryQueueStorage,
  RuntimeCoordinator,
  SNAPSHOT_DATA_FORMAT_VERSION,
  SYNC_PROTOCOL_VERSION,
  type MutationSpec,
  type RuntimeCoordinatorDeps,
  type SpaceSummary,
} from '@budgero/runtime';
import type { Services } from '@budgero/core/browser';
import type { NodeSqlJsAdapter } from '@budgero/core/database/node-sqljs-adapter.js';
import {
  executeMutationOp,
  getInvalidatesForOp,
  getUndoSpec,
  isUnrecordedOp,
  prepareMutationArgs,
} from '@budgero/ops';
import { setRuntime } from '@budgero/ops/runtime';
import { randomUUID } from 'node:crypto';
import WS from 'ws';
import { dumpDb, type Dump } from './dump.js';
import { createHeadlessDatabase, headlessMigrationRunner } from '../src/platform/database.js';
import { HeadlessHttp } from '../src/platform/http.js';
import { servicesFor } from '../src/platform/services.js';
import { installLocalStorageShim } from '../src/platform/storage.js';
import { buildWebSocketUrl } from '../src/platform/websocket.js';

export interface PeerOpts {
  url: string;
  /** Origin header sent on HTTP and the WS upgrade (must be in WEBSOCKET_ALLOWED_ORIGINS). */
  origin: string;
  user: string;
  password: string;
  spaceId: string;
  spaceKey: Uint8Array;
  /** The space key is unwrapped from the server copy with this, then checked against `spaceKey`. */
  masterPassword: string;
}

/**
 * A second client that writes: the RuntimeCoordinator as the web app wires it (master password, KeyVault
 * unwrapping the server's encrypted_space_key, uploads on), over the headless platform pieces (sql.js
 * adapter + servicesFor) and a `ws` socket that sends Origin. The op registry reads the module-global
 * runtime, so ONE Peer per process: the headless under test runs in its own process.
 */
export class Peer {
  private constructor(
    private readonly coordinator: RuntimeCoordinator,
    private readonly opts: PeerOpts
  ) {}

  static async start(opts: PeerOpts): Promise<Peer> {
    if (typeof (globalThis as { localStorage?: unknown }).localStorage === 'undefined')
      installLocalStorageShim();
    // the headless shim refuses mutation frames; the peer needs a plain socket that sends Origin
    (globalThis as { WebSocket?: unknown }).WebSocket = class extends WS {
      constructor(url: string) {
        super(url, { headers: { Origin: opts.origin } });
      }
    };
    // the offline queue persists to IndexedDB, which Node lacks: keep the peer's queue in memory
    const mem = new InMemoryQueueStorage();
    Object.assign(IndexedDBQueueStorage.prototype, {
      load: (spaceId: string) => mem.load(spaceId),
      save: (spaceId: string, q: Parameters<InMemoryQueueStorage['save']>[1]) =>
        mem.save(spaceId, q),
      clear: (spaceId: string) => mem.clear(spaceId),
    });
    let token: string | null = null;
    const http = new HeadlessHttp({
      baseUrl: opts.url,
      origin: opts.origin,
      getToken: () => token,
    });
    token = (await http.login(opts.user, opts.password)).token;
    const clientSession = randomUUID();

    let currentDb: object | undefined;
    const services = (): Services => servicesFor(currentDb!);

    const deps: RuntimeCoordinatorDeps = {
      getToken: async () => token,
      checkApiHealth: () => http.checkApiHealth(),
      uploadBlob: (spaceId, data, version, keyVersion, mutationVersion, outOfBand) =>
        uploadBlob(
          opts,
          () => token,
          spaceId,
          data,
          version,
          keyVersion,
          mutationVersion,
          outOfBand
        ),
      downloadBlob: (spaceId) => http.downloadBlob(spaceId),
      hasLocalDatabase: async () => false,
      getDatabaseState: (spaceId) => http.getDatabaseState(spaceId),
      getProfile: () => http.getProfile() as Promise<{ primary_space_id?: string } | null>,
      listSpaces: () => http.listSpaces() as Promise<SpaceSummary[]>,
      uploadEncryptedKey: async () => {
        throw new Error(
          'bench peer: the space key must already be on the server (createSpace uploads it)'
        );
      },
      createDatabase: async (data) => {
        const db = await createHeadlessDatabase(data);
        if (currentDb === undefined)
          setRuntime({ services: () => servicesFor(currentDb ?? db), mutationsRouter: () => null });
        currentDb = db;
        return db;
      },
      migrationRunner: headlessMigrationRunner,
      executeOp: (op, payload, context) => executeMutationOp(op, payload, context),
      getUndoSpec: (op) => getUndoSpec(op),
      getInvalidatesForOp: (op) => getInvalidatesForOp(op),
      getInvalidatesForCall: (op, args) => getInvalidatesForOp(op, args),
      // as AppRuntime: the device-local audit log (mutation_history)
      recordHistory: (entry) => {
        try {
          services().mutationHistory.record({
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
      // shortcut: AppRuntime also resolves the budget from the touched entity; the bench's ops carry budgetId
      // or the space has one budget. Upgrade if a scenario writes entity-only ops in a multi-budget space.
      resolveHistoryBudgetId: (c) => {
        if (isUnrecordedOp(c.op)) return null;
        const b = (c.payload as { budgetId?: unknown })?.budgetId;
        if (typeof b === 'number') return b;
        return (services().budgets.getAllBudgets(c.spaceId)[0]?.ID as number | undefined) ?? null;
      },
      syncTransportPolicy: {
        getWebSocketUrl: (spaceId, t) =>
          buildWebSocketUrl(opts.url, spaceId, t ?? '', clientSession),
      },
    };
    const coordinator = new RuntimeCoordinator(deps);
    const self = new Peer(coordinator, opts);
    try {
      await coordinator.init({ masterPassword: opts.masterPassword });
      const key = await coordinator.requireSpaceKey(opts.spaceId);
      if (Buffer.compare(Buffer.from(key), Buffer.from(opts.spaceKey)) !== 0) {
        throw new Error('bench peer: the server copy of the space key does not unwrap to spaceKey');
      }
      await self.waitSynced();
      return self;
    } catch (e) {
      await self.stop();
      throw e;
    }
  }

  get db(): NodeSqlJsAdapter {
    const db = this.coordinator.getDatabase();
    if (!db) throw new Error('bench peer: no database');
    return db as unknown as NodeSqlJsAdapter;
  }

  services(): Services {
    return servicesFor(this.db);
  }

  /** A local op as the web app runs it: prepare once (IDs, rates), then execute (undo, history, sync). */
  // shortcut: no continuous rules (the bench creates none); add the app's rules pass if a scenario needs them
  async write(op: string, args: Record<string, unknown>): Promise<unknown> {
    const spec: MutationSpec = { op, payload: await prepareMutationArgs(op, args) };
    return (await this.coordinator.executeMutation(spec)).result;
  }

  async uploadNow(): Promise<void> {
    await this.waitSynced();
    await this.coordinator.save();
  }

  /** The server relays it as `sync_state_changed` with `out_of_band: true`. */
  async uploadOutOfBand(): Promise<void> {
    await this.coordinator.save({ outOfBand: true });
  }

  dump(): Dump {
    return dumpDb(this.db);
  }

  /** The same core calls as the headless GET /v1/months/{m}, for the last n months (oldest first). */
  async months(n: number, budgetId?: number): Promise<unknown[]> {
    const s = this.services();
    const b = budgetId ?? (s.budgets.getAllBudgets(this.opts.spaceId)[0]?.ID as number);
    const now = new Date();
    const out: unknown[] = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      out.push({
        month,
        categories: s.monthlyBudgets.getMonthlyBudget(month, b),
        readyToAssign: s.monthlyBudgets.getReadyToAssignBreakdown(b, month),
      });
    }
    return out;
  }

  /** The mutation-log position applied locally. */
  cursor(): number | undefined {
    return this.coordinator.getSyncDiagnostics()?.cursor;
  }

  /** Offline queue empty, initial catch-up settled, no catch-up running, socket up. */
  async waitSynced(timeoutMs = 30_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const d = this.coordinator.getSyncDiagnostics();
      if (
        d &&
        d.connected &&
        d.initialCatchUpSettled &&
        d.pendingCount === 0 &&
        !d.catchUpInProgress
      )
        return;
      if (Date.now() > end)
        throw new Error(`bench peer: not synced within ${timeoutMs} ms: ${JSON.stringify(d)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async stop(): Promise<void> {
    this.coordinator.destroy();
  }
}

async function uploadBlob(
  opts: PeerOpts,
  token: () => string | null,
  spaceId: string,
  data: Uint8Array,
  version: number | undefined,
  keyVersion: number,
  mutationVersion?: number,
  outOfBand?: boolean
): Promise<{ version: number }> {
  // headers as api-client.ts blobApi.uploadBlob
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    Origin: opts.origin,
    Authorization: `Bearer ${token()}`,
    'X-Data-Format-Version': String(SNAPSHOT_DATA_FORMAT_VERSION),
    'X-Budgero-Protocol': String(SYNC_PROTOCOL_VERSION),
  };
  if (version !== undefined) headers['X-Database-Version'] = String(version);
  if (keyVersion !== undefined) headers['X-Encryption-Key-Version'] = String(keyVersion);
  if (mutationVersion !== undefined) headers['X-Mutation-Version'] = String(mutationVersion);
  if (outOfBand) headers['X-Out-Of-Band'] = '1';
  const res = await fetch(
    `${opts.url.replace(/\/+$/, '')}/database/blob?space_id=${encodeURIComponent(spaceId)}`,
    {
      method: 'POST',
      headers,
      body: data,
      signal: AbortSignal.timeout(30_000), // api-client uploadBinary default
    }
  );
  const text = await res.text();
  if (!res.ok) {
    // database-sync reads `status` + a JSON `response` for 409 version conflicts
    throw Object.assign(new Error(`upload ${res.status}: ${text.slice(0, 200)}`), {
      status: res.status,
      response: text,
    });
  }
  try {
    return JSON.parse(text) as { version: number };
  } catch {
    return {} as { version: number }; // as uploadBinary: a non-JSON 2xx body reads as {}
  }
}
