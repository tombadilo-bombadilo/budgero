import type { MutationSpec, SyncDiagnostics, WsMessage } from '@budgero/runtime';
import {
  envConfigDir,
  DEFAULT_PORT,
  loadConfig,
  type HeadlessConfig,
  type Token,
} from './config.js';
import { configureCrashPoints, crashAt, CRASH_POINTS, type CrashPoint } from './crash-points.js';
import { ConfigError } from './errors.js';
import type { HaltReason } from './exit-codes.js';
import { clearExitInfo, readExitInfo, writeExitInfo, type ExitInfo } from './exit-info.js';
import { Mutex } from './locks.js';
import { clearApiPort } from './api-port.js';
import { acquireWorkerLock, realLockMe, type LockMe } from './single-instance.js';
import { log } from './logging.js';
import { StateMachine, type ExitCode } from './state.js';
import { BUNDLED_VERSION } from './version.js';
import type { FileChain } from './platform/files.js';
import {
  BadResponse,
  classifyFailure,
  HeadlessHttp,
  installFetchBaseUrl,
} from './platform/http.js';
import { recordHalt, trimHalts } from './platform/halts.js';
import { Ledger } from './platform/ledger.js';
import { Quarantine } from './platform/quarantine.js';
import { OutboxStorage } from './platform/queue-storage.js';
import { installLocalStorageShim } from './platform/storage.js';
import { installWebSocketShim, type WebSocketShimOptions } from './platform/websocket.js';
import {
  buildCoordinator,
  type CoordinatorCtx,
  type CoordinatorHttp,
} from './runtime/coordinator.js';
import { startApi } from './api/server.js';
import { servicesFor } from './platform/services.js';
import { WriteEngine } from './writes/engine.js';
import { SendWindow, type NackStatus } from './writes/send-window.js';
import { Verdicts } from './writes/verdict.js';
import { drainPushQueue } from './writes/push-drain.js';

export interface ApiServer {
  close(): Promise<void>;
}
/** Mutable: filled in as startup progresses (for /v1/status). */
export interface StartupInfo {
  /** The previous run's exit-info, read before it is cleared. */
  lastExit?: ExitInfo;
  /** The server's build_version; it may differ from ours (logged once, never a halt). */
  serverVersion?: string;
  bundledVersion: string;
  /** Set once the activation report was accepted: reads open in bootstrapping (stale). */
  readsOpen?: boolean;
}
/** The slice of the coordinator the API reads; absent before step 6. */
export interface ApiCoordinator {
  getDatabase?(): unknown;
  getSyncDiagnostics(): { cursor?: number } | null;
}
/** What startApi receives; stores are absent in not_configured. */
export interface ApiCtx {
  sm: StateMachine;
  dir: string;
  port: number;
  tokens: Token[];
  config?: HeadlessConfig;
  info: StartupInfo;
  ledger?: Ledger;
  quarantine?: Quarantine;
  outbox?: OutboxStorage;
  /** `last_nack` / `outbox_divergent` for /v1/status. */
  nacks?: NackStatus;
  applyPhaseLock: Mutex;
  /** The write engine; absent in not_configured. */
  writes?: WriteEngine;
  coordinator: () => ApiCoordinator | undefined;
  /** Exit through the coordinator (rebuild); before it exists, straight out. */
  exit: (code: ExitCode, reason: string) => void;
  halt: (reason: HaltReason) => Promise<void>;
  /** `--bench`: serves GET /v1/debug/db (the version-check bypass reads the CLI args, not this). */
  bench?: boolean;
}

export type StartupHttp = CoordinatorHttp &
  Pick<HeadlessHttp, 'versionLatest' | 'login'> &
  Partial<Pick<HeadlessHttp, 'pushQueue' | 'ackPushItem'>>;
type Built = {
  coordinator: {
    halt(reason: string): void;
    getDatabase?(): unknown;
    getSyncDiagnostics(): SyncDiagnostics | null;
    getEncryption?(): {
      decryptMutation(
        p: string
      ): Promise<{ v?: number; op: string; args: Record<string, unknown> }>;
    } | null;
    isMutationApplied?(id: string): boolean;
  };
  executeMutation(spec: MutationSpec, onPrepared: () => void): Promise<{ result: unknown }>;
  activate(): Promise<void>;
  /** IDs of the budgets in the open DB for the configured space ([] before a DB is open). */
  budgetIds(): number[];
  rules: { onSocketOpenOrClose(): void };
  haltWith(reason: HaltReason): Promise<void>;
  exit(code: ExitCode, reason: string): void;
};

export interface MainDeps {
  http: (opts: { baseUrl: string; origin: string; getToken: () => string | null }) => StartupHttp;
  installWebSocketShim: (opts: WebSocketShimOptions) => void;
  buildCoordinator: (ctx: CoordinatorCtx) => Built;
  startApi: (ctx: ApiCtx) => Promise<ApiServer>;
  exit: (code: number) => never;
  now: () => number;
  /** worker.lock identity and clock (tests inject a virtual sleep). */
  lockMe: () => LockMe;
}

export const defaultDeps: MainDeps = {
  http: (o) => new HeadlessHttp(o),
  installWebSocketShim,
  buildCoordinator,
  startApi,
  exit: (code) => process.exit(code),
  now: () => Date.now(),
  lockMe: realLockMe,
};

const REFRESH_LEAD_MS = 5 * 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1; // setTimeout fires at once above this (720 h TTL is larger)
const POLL_MS = 250;
const PUSH_DRAIN_MS = 60_000;
const LEDGER_PRUNE_MS = 24 * 3_600_000;

interface Args {
  dir: string;
  bench: boolean;
  crashAt?: CrashPoint;
  error?: string;
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): Args {
  const args: Args = { dir: envConfigDir(env), bench: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i]!.split(/=(.*)/s, 2) as [string, string | undefined];
    const value = () => {
      const v = inline ?? argv[++i];
      return v?.startsWith('--') ? undefined : v; // `--config-dir --bench`: a missing value, not a dir
    };
    if (flag === '--bench') args.bench = true;
    else if (flag === '--config-dir') {
      const d = value();
      if (d) args.dir = d;
      else args.error ??= 'config:argv';
    } else if (flag === '--crash-at') {
      const p = value();
      if ((CRASH_POINTS as readonly string[]).includes(p ?? '')) args.crashAt = p as CrashPoint;
      else args.error ??= 'config:crash-at';
    } else args.error ??= 'config:argv';
  }
  return args;
}

export interface Startup {
  sm: StateMachine;
  run(): Promise<void>;
  shutdown(): Promise<void>;
  fatal(err: unknown): void;
  stop(): Promise<void>;
  blobCheckPassed(): boolean;
}

/** Startup steps 1–9. Signals are wired by main.ts onto shutdown()/fatal(). */
export function runStartup(argv: string[], deps: MainDeps): Startup {
  const sm = new StateMachine();
  const applyPhaseLock = new Mutex();
  const startedAt = deps.now();
  const args = parseArgs(argv);
  const { dir } = args;
  const info: StartupInfo = { bundledVersion: BUNDLED_VERSION };
  const chains: FileChain[] = [];
  const nacks: NackStatus = { last: null, divergent: false };
  let sendWindow: SendWindow | undefined;
  let outbox: OutboxStorage | undefined;
  let built: Built | undefined;
  let api: ApiServer | undefined;
  let token: string | null = null;
  let stopped = false;
  let workerLock: { release(): void; stopHeartbeat(): void } | undefined;
  let exiting = false;
  let blobCheckPassed = false;
  let consecutive401 = 0;
  let refreshTimer: NodeJS.Timeout | undefined;
  let refreshing: Promise<void> | undefined;
  let settleTimer: NodeJS.Timeout | undefined;
  let drainTimer: NodeJS.Timeout | undefined;
  let pruneTimer: NodeJS.Timeout | undefined;
  const sleeps = new Set<NodeJS.Timeout>();

  const uptime = () => Math.round((deps.now() - startedAt) / 1000);
  const outboxSize = () => outbox?.currentIds().size ?? 0;
  const aborted = () =>
    stopped ||
    exiting ||
    sm.haltReason !== undefined ||
    sm.scheduled !== null ||
    sm.state === 'shutting_down';
  const exitNow = (code: number, reason: string): void => {
    exiting = true;
    workerLock?.release();
    writeExitInfo(dir, {
      code,
      reason,
      at: new Date().toISOString(),
      uptime_s: uptime(),
      ...(outbox ? { outbox_size: outboxSize() } : {}),
    });
    log('info', 'worker exit', { code, reason });
    deps.exit(code);
  };
  const halt = (reason: HaltReason) => built!.haltWith(reason);
  const sleep = (ms: number) =>
    new Promise<void>((r) => {
      const t = setTimeout(() => {
        sleeps.delete(t);
        r();
      }, ms);
      sleeps.add(t);
    });

  /** Transport ⇒ retry with backoff 1 s → 30 s; undefined when aborted meanwhile. */
  async function withRetry<T>(what: string, fn: () => Promise<T>): Promise<T | undefined> {
    for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
      if (aborted()) return undefined;
      try {
        return await fn();
      } catch (e) {
        if (classifyFailure(e) !== 'transport') throw e;
        log('warn', `${what}: transport failure, retrying`, { err: e, delayMs: delay });
        await sleep(delay);
      }
    }
  }

  // a halted or terminating process never logs in again (a refresh would fire up to 30 days later)
  const ended = () => sm.state === 'halted' || sm.state === 'shutting_down';
  sm.onStateChange((s) => {
    if (s === 'halted' || s === 'shutting_down') clearTimeout(refreshTimer);
  });

  const scheduleRefresh = (expiresAt: number): void => {
    clearTimeout(refreshTimer);
    if (ended()) return;
    const delay = expiresAt - REFRESH_LEAD_MS - deps.now();
    refreshTimer = setTimeout(
      () => (delay > MAX_TIMER_MS ? scheduleRefresh(expiresAt) : void refreshToken()),
      Math.min(Math.max(delay, 0), MAX_TIMER_MS)
    );
    refreshTimer.unref?.();
  };

  /**
   * Re-login; a 401 (or any non-transport failure) ⇒ halt auth_failed; transport ⇒ retry in 30 s.
   * An access key has nothing to refresh: the 401 that asked for it means the key is revoked or unknown.
   */
  const refreshToken = (): Promise<void> =>
    (refreshing ??= (async () => {
      if (config!.auth === 'accessKey') return void halt('auth_failed');
      try {
        const r = await http.login(config!.user!, password!);
        token = r.token;
        scheduleRefresh(r.expiresAt);
      } catch (e) {
        if (classifyFailure(e) !== 'transport') return void halt('auth_failed');
        clearTimeout(refreshTimer);
        if (ended()) return;
        log('warn', 'token refresh: transport failure, retrying', { err: e });
        refreshTimer = setTimeout(() => void refreshToken(), 30_000);
        refreshTimer.unref?.();
      }
    })().finally(() => {
      refreshing = undefined;
    }));

  let config: HeadlessConfig | undefined;
  let password: string | undefined;
  let accessKey: string | undefined;
  let http!: StartupHttp;
  const blobVersion = () => built?.coordinator.getSyncDiagnostics()?.blobVersion ?? 0;

  async function onOpen(): Promise<void> {
    consecutive401 = 0;
    blobCheckPassed = false; // gate closed until this connection's check passes
    try {
      const state = await http.getDatabaseState(config!.spaceId);
      if (state && state.version > blobVersion()) {
        sm.set('restoring', 'blob_newer');
        built!.exit(77, 'blob_newer');
      } else blobCheckPassed = true;
    } catch (e) {
      log('warn', 'blob check failed, retried on the next open', { err: e });
    }
    built!.rules.onSocketOpenOrClose();
  }

  const wsOptions = (origin: string, readOnly: boolean): WebSocketShimOptions => ({
    origin,
    readOnly,
    onOpen: () => void onOpen(),
    onUpgradeStatus: (status) => {
      if (status === 426) void halt('protocol_426');
      else if (status === 404) void halt('space_reset');
      else if (status === 403) void halt('ws_forbidden');
      else if (status === 401) {
        if (++consecutive401 >= 2) void halt('auth_failed');
        else void refreshToken();
      }
    },
    onCloseReason: (reason) => {
      blobCheckPassed = false;
      if (reason === 'space_reset') void halt('space_reset');
      else if (reason === 'member_removed' || reason === 'blocked') void halt('access_denied');
      built!.rules.onSocketOpenOrClose();
    },
    onFrameOut: (frame) => sendWindow!.onFrameOut(frame),
    onMutationSent: () => crashAt('after_send_before_ack', outboxSize()),
    onFrameIn: (frame: WsMessage) => {
      if (frame.type === 'mutation_applied' || frame.mutations?.length) crashAt('ws_before_apply');
      // out-of-band restore: the 77 is decided here, not on beforeRestore: upstream skips a download within
      // 5 s of the last one and retries 5.5 s later
      if (
        frame.type === 'sync_state_changed' &&
        frame.out_of_band === true &&
        typeof frame.version === 'number' &&
        frame.version > blobVersion()
      ) {
        sm.set('restoring', 'out_of_band');
        built!.exit(77, 'out_of_band');
      }
    },
  });

  function watchSettled(): void {
    const check = () => {
      if (aborted()) return void clearInterval(settleTimer);
      if (!built!.coordinator.getSyncDiagnostics()?.initialCatchUpSettled) return;
      clearInterval(settleTimer);
      if (sm.startupDrain) return; // stays restoring until the outbox empties (75)
      if (sm.episode)
        sm.episode.priorState = 'live'; // a restore episode closes back to live
      else sm.set('live', 'catch_up_settled');
      startPushDrain();
    };
    settleTimer = setInterval(check, POLL_MS);
    settleTimer.unref?.();
    check();
  }

  // Push API queue: what the web app does at startup, every minute while live. Read-only never writes.
  let drainRunning = false;
  let drainWrites: WriteEngine | undefined;
  const drainRefused = new Set<string>(); // 422 items already logged: they stay pending, logged once
  let drainLeft = 0;
  function startPushDrain(): void {
    if (config!.readOnly || drainTimer || !http.pushQueue || !http.ackPushItem || !drainWrites)
      return;
    const writes = drainWrites;
    const pass = async () => {
      const c = built?.coordinator;
      const enc = c?.getEncryption?.();
      if (drainRunning || aborted() || sm.state !== 'live' || !c || !enc) return;
      drainRunning = true;
      try {
        const o = await drainPushQueue({
          queue: () => http.pushQueue!(config!.spaceId),
          ack: (id, status) => http.ackPushItem!(id, status),
          decrypt: (p) => enc.decryptMutation(p),
          services: () => {
            const db = c.getDatabase?.();
            return db ? servicesFor(db as object) : undefined;
          },
          applied: (id) => c.isMutationApplied?.(id) ?? false,
          recorded: (key) => writes.hasRecord(key),
          execute: (req) => writes.execute(req),
          budgetIds: () => built?.budgetIds() ?? [],
          refused: drainRefused,
        });
        // items left pending come back every minute: log a pass only when something changed
        if (o.processed || o.failed || o.left !== drainLeft)
          log('info', 'push drain pass', { ...o });
        drainLeft = o.left;
      } catch (e) {
        log('warn', 'push drain pass failed, retried next minute', { err: e });
      } finally {
        drainRunning = false;
      }
    };
    drainTimer = setInterval(() => void pass(), PUSH_DRAIN_MS);
    drainTimer.unref?.();
    void pass();
  }

  async function run(): Promise<void> {
    // 1. CLI, crash points, localStorage, lock, exit-info, config
    if (args.error) return exitNow(1, args.error);
    configureCrashPoints({ dir, point: args.crashAt });
    installLocalStorageShim();
    let loaded: Awaited<ReturnType<typeof loadConfig>>;
    try {
      workerLock = await acquireWorkerLock(dir, deps.lockMe());
      // after the lock: it proves the dir writable (else config:dir) and that no other worker owns exit-info
      info.lastExit = readExitInfo(dir);
      clearExitInfo(dir);
      await clearApiPort(dir); // a stale api-port would point a supervisor at the last run's port
      loaded = await loadConfig(dir, process.getuid?.());
    } catch (e) {
      if (e instanceof ConfigError) return exitNow(1, e.reason);
      throw e;
    }
    const apiBase = {
      sm,
      dir,
      info,
      applyPhaseLock,
      bench: args.bench,
      coordinator: () => built?.coordinator,
      exit: (code: ExitCode, reason: string) => {
        // called once the answer is flushed (routes-admin `after`)
        if (built) built.exit(code, reason);
        // no coordinator to rebuild yet
        else if (sm.scheduleExit(code, reason)) exitNow(code, reason);
      },
      halt: async (reason: HaltReason) => {
        if (built) return built.haltWith(reason);
        sm.halt(reason);
        await recordHalt(dir, reason).catch((e) =>
          log('error', 'halts.log append failed', { reason, err: e })
        );
      },
    };
    if (loaded === 'not_configured') {
      sm.set('not_configured');
      api = await deps.startApi({ ...apiBase, port: DEFAULT_PORT, tokens: [] });
      return;
    }
    config = loaded.config;
    password = loaded.secrets.password;
    accessKey = loaded.secrets.accessKey;
    const { spaceId } = config;
    sm.set('bootstrapping');
    // 2. tokens: loaded with the config, handed to the API below
    // 3. halts.log
    await trimHalts(dir).catch((e) => log('warn', 'halts.log trim failed', { err: e })); // before any recordHalt can append
    // 4. outbox, ledger and quarantine; ledger reconciliation
    let pending: Set<string> | undefined; // drain tracker, armed after reconciliation
    const box: OutboxStorage = new OutboxStorage(dir, {
      onEnqueued: (e) => {
        pending?.add(e.id);
        return verdicts.onEnqueued(e);
      },
      onDequeued: (id, cause) => {
        const verdict = verdicts.onDequeued(id, cause); // in-memory part runs synchronously
        sendWindow?.onDequeued(); // the new head goes out (the outbox order is already updated)
        if (pending?.delete(id) && pending.size === 0 && sm.startupDrain) {
          built?.exit(75, 'drain_complete'); // idempotent: scheduleExit accepts only the first
        }
        return verdict;
      },
      onClear: () => void built?.haltWith('queue_cleared'),
      onDurableFailure: (err) => {
        log('error', 'outbox dequeue save failed', { err });
        return apiBase.halt('durable_write_failed');
      },
    });
    outbox = box;
    const ledger = new Ledger(dir, (id) => box.currentIds().has(id));
    const sw = new SendWindow({ queueOrder: () => box.queueOrder(), readOnly: config.readOnly });
    sendWindow = sw;
    // the latch holds every mutation frame; the rebuild answers the in-flight request before the 75
    const verdicts = new Verdicts({
      ledger,
      sm,
      onReordered: () => {
        sw.closeLatch();
        built?.exit(75, 'reordered');
      },
    });
    const quarantine = new Quarantine(dir);
    const writes = new WriteEngine({
      sm,
      ledger,
      verdicts,
      applyPhaseLock,
      dir,
      quarantine,
      outbox: outboxSize,
      diagnostics: () => built?.coordinator.getSyncDiagnostics() ?? null,
      blobCheckPassed: () => blobCheckPassed,
      run: (spec, onPrepared) => built!.executeMutation(spec, onPrepared),
      exit: (code, reason) => built!.exit(code, reason),
      halt,
    });
    drainWrites = writes;
    chains.push(box.chain, ledger.chain, quarantine.chain, quarantine.failuresChain);
    try {
      const entries = await box.load(spaceId);
      await ledger.load();
      await quarantine.load();
      const { append, remove } = ledger.reconcile(box.currentIds(), entries);
      if (append.length || remove.length) {
        const drop = new Set(remove);
        await box.save(spaceId, [...entries.filter((e) => !drop.has(e.id)), ...append]);
      }
      // drain rule: ops in the outbox now dequeue during the startup drain, with no verdict
      ledger.markDrained(box.currentIds());
      await ledger.save();
      await ledger.prune(new Date()); // terminal records older than 30 days
      if (box.currentIds().size === 0) await quarantine.dropTainted();
    } catch (e) {
      if (e instanceof ConfigError) return exitNow(1, e.reason);
      throw e;
    }
    pruneTimer = setInterval(
      () =>
        void ledger
          .prune(new Date())
          .catch((e) => log('warn', 'ledger prune failed, retried in 24 h', { err: e })),
      LEDGER_PRUNE_MS
    );
    pruneTimer.unref?.();
    pending = box.currentIds();
    if (pending.size > 0) {
      sm.startupDrain = true;
      sm.set('restoring', 'startup_drain');
    }
    api = await deps.startApi({
      ...apiBase,
      port: config.port,
      tokens: loaded.secrets.tokens,
      config,
      ledger,
      quarantine,
      outbox: box,
      nacks,
      writes,
    });
    // 5. nacked check: admin routes only, no activation, no halts.log entry
    const ids = box.currentIds();
    if (ledger.records().some((r) => r.ops.some((o) => o.state === 'nacked' && ids.has(o.opId)))) {
      nacks.divergent = true; // /v1/status.outbox_divergent
      sm.set('outbox_blocked', 'nack_blocked');
      return;
    }
    // 6. read-only check: a read-only worker never sends, so a non-empty outbox would never drain
    if (config.readOnly && ids.size > 0) return exitNow(1, 'outbox_in_readonly');
    // shim before the coordinator: the transport reads globalThis.WebSocket
    const origin = process.env.BUDGERO_ORIGIN ?? new URL(config.url).origin;
    http = deps.http({ baseUrl: config.url, origin, getToken: () => token });
    deps.installWebSocketShim(wsOptions(origin, config.readOnly));
    installFetchBaseUrl(config.url); // core's FX fetch is relative (`/api/v1/exchange-rates`): without a base it throws and the rate is lost
    built = deps.buildCoordinator({
      dir,
      baseUrl: config.url,
      spaceId,
      spaceKey: loaded.secrets.spaceKey,
      sm,
      applyPhaseLock,
      http,
      getToken: async () => token,
      outbox: box,
      onMutationAck: (id, version) => verdicts.onMutationAck(id, version),
      writes: { window: sw, ledger, status: nacks },
      writesInFlight: writes,
      quarantine,
      chains,
      startedAt,
    });
    // 7. version check: proves the url answers as Budgero. A different build is fine (the sync protocol and the
    // data format are checked on their own: a newer format is the WebSocket's 426 and the nack format_too_new)
    let version: { build_version?: unknown } | undefined;
    try {
      version = await withRetry('version check', () => http.versionLatest());
    } catch (e) {
      log('error', 'version check failed', { err: e });
      return void (await halt(
        e instanceof BadResponse ? 'bootstrap_failed:bad_response' : 'version_mismatch'
      ));
    }
    if (!version) return;
    if (typeof version.build_version !== 'string' || version.build_version === '') {
      log('error', 'version check: the answer has no build_version');
      return void (await halt('version_mismatch'));
    }
    info.serverVersion = version.build_version;
    if (version.build_version !== BUNDLED_VERSION) {
      log('info', 'server version differs', {
        server: version.build_version,
        bundled: BUNDLED_VERSION,
      });
    }
    // 8. login (an access key is the bearer as it is: no login, no refresh)
    if (accessKey !== undefined) {
      token = accessKey;
      return activate();
    }
    let session: { token: string; expiresAt: number } | undefined;
    try {
      session = await withRetry('login', () => http.login(config!.user!, password!));
    } catch (e) {
      log('error', 'login failed', { err: e });
      return void (await halt(
        e instanceof BadResponse ? 'bootstrap_failed:bad_response' : 'auth_failed'
      ));
    }
    if (!session || aborted()) return;
    token = session.token;
    scheduleRefresh(session.expiresAt);
    return activate();
  }

  // 9. activate (the activation verdict runs inside onSpaceActivated)
  async function activate(): Promise<void> {
    if (!built || !config || aborted()) return;
    await built.activate();
    if (!aborted()) {
      const budgets = built.budgetIds();
      if (!budgets.includes(config!.budgetId)) {
        log('error', 'budgetId is not a budget of the space', {
          budgetId: config!.budgetId,
          budgets,
        });
        return void (await halt('config:budget_not_found'));
      }
      info.readsOpen = true; // onSpaceActivated judged the activation without a verdict
    }
    crashAt('before_catchup_settled');
    watchSettled();
  }

  async function shutdown(): Promise<void> {
    if (exiting) return;
    exiting = true;
    sm.set('shutting_down');
    try {
      await applyPhaseLock.waitIdle();
      built?.coordinator.halt('shutdown');
      await Promise.all(chains.map((c) => c.settled()));
    } catch (e) {
      log('error', 'shutdown step failed, exiting anyway', { err: e });
    }
    exitNow(143, 'term'); // direct, never via scheduleExit: nothing may outrank it
  }

  function fatal(err: unknown): void {
    log('error', 'uncaught', { err });
    exitNow(1, 'uncaught');
  }

  async function stop(): Promise<void> {
    stopped = true;
    workerLock?.stopHeartbeat();
    clearTimeout(refreshTimer);
    clearInterval(settleTimer);
    clearInterval(drainTimer);
    clearInterval(pruneTimer);
    for (const t of sleeps) clearTimeout(t);
    await api?.close();
  }

  return { sm, run, shutdown, fatal, stop, blobCheckPassed: () => blobCheckPassed };
}
