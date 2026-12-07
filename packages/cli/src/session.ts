// One worker per profile. `serve` and `mcp` own a long-lived one and announce it in `supervisor.json`;
// every other command reuses that worker when it is up, otherwise starts its own for the command.

import { closeSync, existsSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiClient } from './api.js';
import { CliError, readJsonOrUndefined, readTextOrUndefined, writePrivateFile } from './paths.js';
import {
  FILES,
  readMeta,
  readRunToken,
  refreshSpaceName,
  writeRunToken,
  type ProfileMeta,
} from './profile.js';
import { Supervisor, haltError, type WorkerStatus } from './supervisor.js';

export interface SupervisorFile {
  pid: number;
  workerPid?: number;
  persistent: boolean;
  kind: string;
  startedAt: string;
}

export interface Session {
  name: string;
  dir: string;
  meta: ProfileMeta;
  client: ApiClient;
  /** Set when this process runs the worker; undefined when it borrowed one from `serve`/`mcp`. */
  supervisor?: Supervisor;
  /** Stops the worker if this process started it. */
  close(): Promise<void>;
}

/** The worker bundle: `$BUDGERO_WORKER`, else `dist/worker/headless.mjs` next to the CLI bundle. */
export function workerPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.BUDGERO_WORKER) return env.BUDGERO_WORKER;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, 'worker', 'headless.mjs'), // published: dist/budgero.mjs → dist/worker/headless.mjs
    join(here, '..', 'dist', 'worker', 'headless.mjs'), // running from src/ (tests, tsx)
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found)
    throw new CliError(
      'the Budgero worker bundle is missing',
      'reinstall budgero (npx budgero@latest)'
    );
  return found;
}

/**
 * The dir the worker must run in. The headless loads sql.js's wasm from `<cwd>/node_modules/sql.js/dist`,
 * so the cwd is the folder that holds the `node_modules` where sql.js was installed (npm, npx and pnpm alike).
 */
export function workerCwd(): string | undefined {
  try {
    const req = createRequire(import.meta.url);
    const resolved = req.resolve('sql.js');
    const marker = `${sep}node_modules${sep}sql.js${sep}`;
    const i = resolved.lastIndexOf(marker);
    return i >= 0 ? resolved.slice(0, i) : undefined;
  } catch {
    return undefined;
  }
}

export function isAlive(pid: number | undefined): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** On Linux a pid can be checked to be a headless worker for this dir; elsewhere we never kill blindly. */
function isOurWorker(pid: number, dir: string): boolean {
  try {
    const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    return args.some((a) => a.endsWith('headless.mjs')) && args.includes(dir);
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function readSupervisorFile(dir: string): SupervisorFile | undefined {
  return readJsonOrUndefined<SupervisorFile>(join(dir, FILES.supervisor));
}

/** Claims `supervisor.json` (exclusive create). A leftover from a dead process is cleared, its orphaned worker stopped. */
async function claim(dir: string, entry: SupervisorFile): Promise<boolean> {
  const path = join(dir, FILES.supervisor);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600);
      writeSync(fd, JSON.stringify(entry));
      closeSync(fd);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const cur = readSupervisorFile(dir);
      if (cur && isAlive(cur.pid)) return false;
      if (cur?.workerPid && isAlive(cur.workerPid) && isOurWorker(cur.workerPid, dir)) {
        process.kill(cur.workerPid, 'SIGTERM');
        for (let i = 0; i < 100 && isAlive(cur.workerPid); i++) await sleep(100);
      }
      rmSync(path, { force: true });
    }
  }
  return false;
}

function release(dir: string): void {
  const cur = readSupervisorFile(dir);
  if (cur?.pid === process.pid) rmSync(join(dir, FILES.supervisor), { force: true });
}

/** A client for a worker someone else runs (`serve`/`mcp`): port from `api-port`, token from `tokens`. */
function borrowedClient(dir: string, fetcher?: typeof fetch): ApiClient | undefined {
  const token = readRunToken(dir);
  if (!token) return undefined;
  return new ApiClient({
    token,
    fetcher,
    baseUrl: () => {
      const port = readTextOrUndefined(join(dir, FILES.apiPort))?.trim();
      return port && /^\d+$/.test(port) ? `http://127.0.0.1:${port}` : undefined;
    },
  });
}

export interface OpenOptions {
  /** `serve`/`mcp`: keep the worker and let other commands use it. */
  persistent?: boolean;
  kind?: string;
  /** Which worker state counts as ready (default: live). */
  accept?: (s: WorkerStatus) => boolean;
  timeoutMs?: number;
  /** For `mcp`/`serve`: start even if the worker is not ready yet (tools then report the state). */
  noWait?: boolean;
  onEvent?: (msg: string) => void;
  fetcher?: typeof fetch;
}

export async function openSession(name: string, opts: OpenOptions = {}): Promise<Session> {
  const { dir, meta: stored } = readMeta(name);
  // serve/mcp run for a long time and print the space name: take the current one (renames in the app)
  const meta = opts.persistent ? await refreshSpaceName(dir, stored, opts.fetcher) : stored;
  const accept = opts.accept ?? ((s: WorkerStatus) => s.state === 'live');
  const until = Date.now() + (opts.timeoutMs ?? 60_000);

  for (;;) {
    const cur = readSupervisorFile(dir);
    if (cur && isAlive(cur.pid)) {
      if (cur.persistent) {
        if (opts.persistent && opts.kind === 'serve')
          throw new CliError(
            `budgero is already running for this profile (${cur.kind}, pid ${cur.pid})`
          );
        const client = borrowedClient(dir, opts.fetcher);
        if (client) {
          if (!opts.noWait) await waitBorrowed(client, accept, until);
          return { name, dir, meta, client, close: async () => {} };
        }
      }
      // another one-off command holds the worker: wait for it to finish
      if (Date.now() > until)
        throw new CliError(`another budgero command (pid ${cur.pid}) is using this profile`);
      await sleep(250);
      continue;
    }
    const entry: SupervisorFile = {
      pid: process.pid,
      persistent: opts.persistent === true,
      kind: opts.kind ?? 'command',
      startedAt: new Date().toISOString(),
    };
    if (!(await claim(dir, entry))) {
      if (Date.now() > until) throw new CliError('another budgero process is using this profile');
      await sleep(250);
      continue;
    }
    const token = writeRunToken(dir);
    const sup = new Supervisor({
      dir,
      workerPath: workerPath(),
      cwd: workerCwd(),
      token,
      fetcher: opts.fetcher,
      onEvent: opts.onEvent,
      onSpawn: (pid) =>
        writePrivateFile(join(dir, FILES.supervisor), JSON.stringify({ ...entry, workerPid: pid })),
    });
    const close = async () => {
      await sup.stop();
      release(dir);
    };
    sup.start();
    try {
      if (!opts.noWait)
        await sup.waitReady({ accept, timeoutMs: Math.max(1000, until - Date.now()) });
    } catch (e) {
      await close();
      throw e;
    }
    const client = new ApiClient({ token, fetcher: opts.fetcher, baseUrl: () => sup.baseUrl() });
    return { name, dir, meta, client, supervisor: sup, close };
  }
}

async function waitBorrowed(
  client: ApiClient,
  accept: (s: WorkerStatus) => boolean,
  until: number
): Promise<void> {
  for (;;) {
    let s: WorkerStatus | undefined;
    try {
      s = await client.status();
    } catch {
      s = undefined;
    }
    if (s && accept(s)) return;
    if (s?.state === 'halted') throw haltError(s.reason);
    if (Date.now() > until)
      throw new CliError(
        `the running Budgero worker is not ready (state: ${s?.state ?? 'unreachable'})`
      );
    await sleep(200);
  }
}
