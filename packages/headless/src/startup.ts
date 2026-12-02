import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SyncDiagnostics, WsMessage } from '@budgero/runtime';
import {
  DEFAULT_CONFIG_DIR,
  DEFAULT_PORT,
  loadConfig,
  type HeadlessConfig,
  type Token,
} from './config.js';
import { configureCrashPoints, crashAt, CRASH_POINTS, type CrashPoint } from './crash-points.js';
import { ConfigError } from './errors.js';
import type { HaltReason } from './exit-codes.js';
import { clearExitInfo, writeExitInfo } from './exit-info.js';
import { Mutex } from './locks.js';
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
import { Quarantine } from './platform/quarantine.js';
import { installLocalStorageShim } from './platform/storage.js';
import { installWebSocketShim, type WebSocketShimOptions } from './platform/websocket.js';
import {
  buildCoordinator,
  type CoordinatorCtx,
  type CoordinatorHttp,
} from './runtime/coordinator.js';
import { startApi } from './api/server.js';

export interface ApiServer {
  close(): Promise<void>;
}
export interface LastExit {
  ts: string;
  code: number;
  reason: string;
}
/** Mutable: filled in as startup progresses (for /v1/status). */
export interface StartupInfo {
  lastExit?: LastExit;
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
  quarantine?: Quarantine;
  applyPhaseLock: Mutex;
  coordinator: () => ApiCoordinator | undefined;
  /** Exit through the coordinator (rebuild); before it exists, straight out. */
  exit: (code: ExitCode, reason: string) => void;
  halt: (reason: HaltReason) => Promise<void>;
  /** `--bench`: opens GET /v1/debug/db. */
  bench?: boolean;
}

export type StartupHttp = CoordinatorHttp & Pick<HeadlessHttp, 'versionLatest' | 'login'>;
type Built = {
  coordinator: {
    halt(reason: string): void;
    getDatabase?(): unknown;
    getSyncDiagnostics(): SyncDiagnostics | null;
  };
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

interface Args {
  dir: string;
  bench: boolean;
  crashAt?: CrashPoint;
  error?: string;
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): Args {
  const args: Args = { dir: env.HEADLESS_CONFIG_DIR || DEFAULT_CONFIG_DIR, bench: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i]!.split(/=(.*)/s, 2) as [string, string | undefined];
    const value = () => inline ?? argv[++i];
    if (flag === '--bench') args.bench = true;
    else if (flag === '--config-dir') args.dir = value() ?? args.dir;
    else if (flag === '--crash-at') {
      const p = value();
      if ((CRASH_POINTS as readonly string[]).includes(p ?? '')) args.crashAt = p as CrashPoint;
      else args.error ??= 'config:crash-at';
    } else args.error ??= 'config:argv';
  }
  return args;
}

/** JSON lines written by an external supervisor, if any; absent file or malformed lines are skipped. */
async function readLastExit(dir: string): Promise<LastExit | undefined> {
  let text: string;
  try {
    text = await readFile(join(dir, 'rebuilds.log'), 'utf8');
  } catch {
    return undefined;
  }
  let last: LastExit | undefined;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      last = JSON.parse(line) as LastExit;
    } catch {
      log('warn', 'rebuilds.log: skipping malformed line');
    }
  }
  return last;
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
  const sleeps = new Set<NodeJS.Timeout>();

  const uptime = () => Math.round((deps.now() - startedAt) / 1000);
  const aborted = () =>
    stopped ||
    exiting ||
    sm.haltReason !== undefined ||
    sm.scheduled !== null ||
    sm.state === 'shutting_down';
  const exitNow = (code: number, reason: string): void => {
    exiting = true;
    workerLock?.release();
    writeExitInfo(dir, { reason, uptime_s: uptime() });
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

  /** Re-login; a 401 (or any non-transport failure) ⇒ halt auth_failed; transport ⇒ retry in 30 s. */
  const refreshToken = (): Promise<void> =>
    (refreshing ??= (async () => {
      try {
        const r = await http.login(config!.user, password!);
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

  const wsOptions = (origin: string): WebSocketShimOptions => ({
    origin,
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
      if (sm.episode)
        sm.episode.priorState = 'live'; // a restore episode closes back to live
      else sm.set('live', 'catch_up_settled');
    };
    settleTimer = setInterval(check, POLL_MS);
    settleTimer.unref?.();
    check();
  }

  async function run(): Promise<void> {
    // 1. CLI, exit-info, crash points, localStorage, config
    clearExitInfo(dir);
    if (args.error) return exitNow(1, args.error);
    configureCrashPoints({ dir, point: args.crashAt });
    installLocalStorageShim();
    let loaded: Awaited<ReturnType<typeof loadConfig>>;
    try {
      workerLock = await acquireWorkerLock(dir, deps.lockMe());
      loaded = await loadConfig(dir, process.getuid!());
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
        if (built) built.exit(code, reason);
        // no coordinator to rebuild yet; setImmediate lets the answer already written go out first
        else if (sm.scheduleExit(code, reason)) setImmediate(() => exitNow(code, reason));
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
    const { spaceId } = config;
    sm.set('bootstrapping');
    // 2. tokens: loaded with the config, handed to the API below
    // 3. rebuilds.log
    await trimHalts(dir).catch((e) => log('warn', 'halts.log trim failed', { err: e })); // before any recordHalt can append
    info.lastExit = await readLastExit(dir);
    // 4. quarantine
    const quarantine = new Quarantine(dir);
    chains.push(quarantine.chain, quarantine.failuresChain);
    try {
      await quarantine.load();
    } catch (e) {
      if (e instanceof ConfigError) return exitNow(1, e.reason);
      throw e;
    }
    api = await deps.startApi({
      ...apiBase,
      port: config.port,
      tokens: loaded.secrets.tokens,
      config,
      quarantine,
    });
    // shim before the coordinator: the transport reads globalThis.WebSocket
    const origin = process.env.BUDGERO_ORIGIN ?? new URL(config.url).origin;
    http = deps.http({ baseUrl: config.url, origin, getToken: () => token });
    deps.installWebSocketShim(wsOptions(origin));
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
      quarantine,
      chains,
      startedAt,
    });
    // 5. version check
    let version: { build_version: string } | undefined;
    try {
      version = await withRetry('version check', () => http.versionLatest());
    } catch (e) {
      log('error', 'version check failed', { err: e });
      return void (await halt(
        e instanceof BadResponse ? 'bootstrap_failed:bad_response' : 'version_mismatch'
      ));
    }
    if (!version) return;
    info.serverVersion = version.build_version;
    if (args.bench && BUNDLED_VERSION === 'dev') {
      log('warn', 'bench with an unversioned bundle: server version not checked', {
        server: version.build_version,
      });
    } else if (version.build_version === 'unknown' || version.build_version !== BUNDLED_VERSION) {
      log('error', 'version mismatch', { server: version.build_version, bundled: BUNDLED_VERSION });
      return void (await halt('version_mismatch'));
    }
    // 6. login
    let session: { token: string; expiresAt: number } | undefined;
    try {
      session = await withRetry('login', () => http.login(config!.user, password!));
    } catch (e) {
      log('error', 'login failed', { err: e });
      return void (await halt(
        e instanceof BadResponse ? 'bootstrap_failed:bad_response' : 'auth_failed'
      ));
    }
    if (!session || aborted()) return;
    token = session.token;
    scheduleRefresh(session.expiresAt);
    // 7. activate (the activation verdict runs inside onSpaceActivated)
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
    for (const t of sleeps) clearTimeout(t);
    await api?.close();
  }

  return { sm, run, shutdown, fatal, stop, blobCheckPassed: () => blobCheckPassed };
}
