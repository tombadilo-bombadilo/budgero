// Runs the bundled headless worker as a child process (contract section 4): restart on exits 75-78
// with backoff, find its port in `api-port`, wait for `/v1/status` to reach a usable state.

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { closeSync, openSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CliError, readTextOrUndefined } from './paths.js';
import { FILES } from './profile.js';

export const RESTART_CODES = new Set([75, 76, 77, 78]);
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;

export interface WorkerStatus {
  state: string;
  reason?: string | null;
  stale?: boolean;
  outbox_size?: number;
  last_nack?: { id: string; code: string; at: string } | null;
  live_since?: string | null;
  last_exit?: { code: number; reason: string; at: string } | null;
  versions?: { server: string | null; bundled: string };
  serverVersion?: string | null;
  bundledVersion?: string;
  [k: string]: unknown;
}

export type SpawnFn = (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;

export interface SupervisorOptions {
  /** The profile dir, which is the headless config dir. */
  dir: string;
  /** Path of the worker bundle (headless.mjs). */
  workerPath: string;
  /** The per-run admin token written to `tokens`. */
  token: string;
  /** Working dir for the worker: sql.js loads its wasm from `<cwd>/node_modules/sql.js/dist`. */
  cwd?: string;
  nodePath?: string;
  spawn?: SpawnFn;
  fetcher?: typeof fetch;
  backoffMs?: { initial: number; max: number };
  /** Live this long and the backoff starts again from `initial`. */
  stableMs?: number;
  /** Called on restarts and failures (the CLI prints them to stderr with --verbose). */
  onEvent?: (msg: string) => void;
  /** Called with each new worker pid. */
  onSpawn?: (pid: number | undefined) => void;
}

const HALT_HINTS: Record<string, string> = {
  auth_failed: 'the access key was revoked or is invalid: run `budgero connect` with a new code',
  access_denied: 'your access to this budget space was removed',
  ws_forbidden: 'the server refused this access key for the space',
  space_reset: 'the budget space was reset in the app: run `budgero connect` again',
  version_mismatch: 'update budgero: npx budgero@latest',
  format_too_new: 'the server uses a newer data format: update budgero (npx budgero@latest)',
  protocol_426: 'the server needs a newer client: update budgero (npx budgero@latest)',
  unknown_op:
    'the budget holds a change this version cannot read: update budgero (npx budgero@latest)',
  key_changed: 'the space key changed: run `budgero connect` again',
  'config:budget_not_found': 'the budget was deleted: run `budgero connect` again',
};

export function haltError(reason: string | null | undefined): CliError {
  const r = reason ?? 'unknown';
  const hint =
    HALT_HINTS[r] ??
    (r.startsWith('config:')
      ? 'the profile is damaged: run `budgero connect` again'
      : 'see the worker log with `budgero status --log`');
  return new CliError(`the Budgero worker stopped: ${r}`, hint);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Last `error`-level message in the worker log (JSON lines), for a worker that exited 1. */
export function lastLoggedError(dir: string): string | undefined {
  const text = readTextOrUndefined(join(dir, FILES.log));
  if (!text) return undefined;
  const lines = text.trimEnd().split('\n').slice(-200).reverse();
  for (const l of lines) {
    try {
      const o = JSON.parse(l) as { level?: string; msg?: string; reason?: string };
      if (o.level === 'error' || o.level === 'fatal')
        return [o.msg, o.reason].filter(Boolean).join(': ');
    } catch {
      if (l.trim()) return l.trim().slice(0, 300); // a crash trace from node itself
    }
  }
  return undefined;
}

export class Supervisor {
  private child: ChildProcess | undefined;

  private port: number | undefined;

  private stopping = false;

  private backoff: number;

  private liveAt = 0;

  private restartTimer: NodeJS.Timeout | undefined;

  private exited: Promise<void> = Promise.resolve();

  failure: CliError | undefined;

  restarts = 0;

  constructor(private readonly o: SupervisorOptions) {
    this.backoff = o.backoffMs?.initial ?? 1000;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  /** `http://127.0.0.1:<port>` of the current worker, once it wrote `api-port`. */
  baseUrl(): string | undefined {
    if (this.port === undefined) {
      const text = readTextOrUndefined(join(this.o.dir, FILES.apiPort))?.trim();
      const n = text ? Number(text) : NaN;
      if (Number.isInteger(n) && n > 0 && n < 65536) this.port = n;
    }
    return this.port === undefined ? undefined : `http://127.0.0.1:${this.port}`;
  }

  start(): void {
    this.stopping = false;
    this.failure = undefined;
    this.spawnOnce();
  }

  private spawnOnce(): void {
    this.port = undefined;
    rmSync(join(this.o.dir, FILES.apiPort), { force: true }); // a stale port would point at a dead worker
    const logPath = join(this.o.dir, FILES.log);
    try {
      if (statSync(logPath).size > LOG_ROTATE_BYTES) renameSync(logPath, `${logPath}.1`);
    } catch {
      // no log yet
    }
    const fd = openSync(logPath, 'a', 0o600);
    const spawn = this.o.spawn ?? nodeSpawn;
    let child: ChildProcess;
    try {
      child = spawn(
        this.o.nodePath ?? process.execPath,
        [this.o.workerPath, '--config-dir', this.o.dir],
        {
          cwd: this.o.cwd,
          // stdout is the worker's JSON log; never ours (under `budgero mcp` our stdout is the protocol)
          stdio: ['ignore', fd, fd],
          env: { ...process.env, HEADLESS_CONFIG_DIR: this.o.dir },
          windowsHide: true,
        }
      );
    } finally {
      closeSync(fd);
    }
    this.child = child;
    this.o.onSpawn?.(child.pid);
    this.exited = new Promise((resolve) => {
      child.once('exit', (code, signal) => {
        this.onExit(child, code, signal);
        resolve();
      });
      child.once('error', (err) => {
        this.failure = new CliError(`cannot start the Budgero worker: ${err.message}`);
        resolve();
      });
    });
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.port = undefined;
    if (this.stopping) return;
    if (code !== null && RESTART_CODES.has(code)) {
      const stable = this.liveAt > 0 && Date.now() - this.liveAt >= (this.o.stableMs ?? 60_000);
      if (stable) this.backoff = this.o.backoffMs?.initial ?? 1000;
      const wait = this.backoff;
      this.backoff = Math.min(this.backoff * 2, this.o.backoffMs?.max ?? 30_000);
      this.liveAt = 0;
      this.restarts += 1;
      this.o.onEvent?.(`worker exited ${code}, restarting in ${Math.round(wait / 100) / 10} s`);
      this.restartTimer = setTimeout(() => {
        this.restartTimer = undefined;
        if (!this.stopping) this.spawnOnce();
      }, wait);
      return;
    }
    if (code === 143 || code === 0 || signal === 'SIGINT' || signal === 'SIGTERM') {
      // Ctrl-C in a terminal reaches the worker too (same process group)
      this.failure = new CliError('the Budgero worker was stopped');
      return;
    }
    const detail = code === 1 ? lastLoggedError(this.o.dir) : undefined;
    this.failure = new CliError(
      `the Budgero worker stopped (exit ${code ?? signal})${detail ? `: ${detail}` : ''}`,
      code === 1 ? 'check the profile, or run `budgero connect` again' : undefined
    );
    this.o.onEvent?.(this.failure.message);
  }

  /** Marks the worker as live now (resets the backoff once it stays up). */
  noteLive(): void {
    if (this.liveAt === 0) this.liveAt = Date.now();
  }

  async status(): Promise<WorkerStatus | undefined> {
    const base = this.baseUrl();
    if (!base) return undefined;
    try {
      const res = await (this.o.fetcher ?? fetch)(`${base}/v1/status`, {
        headers: { authorization: `Bearer ${this.o.token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return undefined;
      return (await res.json()) as WorkerStatus;
    } catch {
      this.port = undefined; // re-read api-port: the worker may have restarted
      return undefined;
    }
  }

  /**
   * Waits until `/v1/status` satisfies `accept` (default: state `live`). A halted worker, or one that
   * stopped for good, throws at once; anything else is waited out until `timeoutMs`.
   */
  async waitReady(
    opts: { timeoutMs?: number; accept?: (s: WorkerStatus) => boolean } = {}
  ): Promise<WorkerStatus> {
    const accept = opts.accept ?? ((s) => s.state === 'live');
    const until = Date.now() + (opts.timeoutMs ?? 60_000);
    let last: WorkerStatus | undefined;
    for (;;) {
      if (this.failure) throw this.failure;
      const s = await this.status();
      if (s) {
        last = s;
        if (s.state === 'live') this.noteLive();
        if (accept(s)) return s;
        if (s.state === 'halted') throw haltError(s.reason);
      }
      if (Date.now() > until)
        throw new CliError(
          `the Budgero worker did not get ready in time (state: ${last?.state ?? 'starting'})`,
          'try again; `budgero status --log` shows the worker log'
        );
      await sleep(150);
    }
  }

  /** SIGTERM, then SIGKILL after `graceMs`. Pending restarts are cancelled. */
  async stop(graceMs = 10_000): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    const { child } = this;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
    await this.exited;
    clearTimeout(timer);
  }
}
