import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HeadlessConfig, Role } from '../src/config.js';
import { readExitInfo } from '../src/exit-info.js';
import { BENCH_ORIGIN } from './docker-server.js';

const PKG = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BUNDLE = join(PKG, 'dist/headless.mjs');
/** The exits a container restart policy relaunches on its own (drain, apply throw, rebuild, retry bootstrap). */
const RELAUNCH = new Set([75, 76, 77, 78]);

export type StatusBody = {
  state: string;
  reason: string | null;
  cursor: number | null;
  [k: string]: unknown;
};
export interface ExitLine {
  ts: string;
  code: number;
  reason: string;
}

export interface RunHeadlessOpts {
  dir: string;
  config: Partial<HeadlessConfig> & Pick<HeadlessConfig, 'url' | 'user' | 'spaceId' | 'budgetId'>;
  secrets: { password: string; spaceKeyB64: string; /** `tokens` file content */ tokens: string };
  crashAt?: string;
  bench?: boolean;
  port?: number;
  /** Echo the worker output to this process's stderr. */
  echo?: boolean;
  /** Test seam: command line run instead of `node dist/headless.mjs`. */
  worker?: string[];
}

export interface HeadlessHandle {
  proc: ChildProcess;
  port: number;
  /** argv of the latest spawn. */
  spawnArgs(): string[];
  /** Everything the worker printed, across relaunches. */
  output(): string;
  status(): Promise<StatusBody>;
  waitState(state: string, timeoutMs: number): Promise<void>;
  /**
   * Code of the first exit after `since` (an index into exits(), default: now). One already logged is
   * returned at once: a 77/78 relaunch may have replaced the worker before the call.
   */
  waitExitCode(timeoutMs: number, since?: number): Promise<number>;
  /** Every worker exit, with the reason from its exit-info. */
  exits(): Promise<ExitLine[]>;
  haltsLog(): Promise<{ ts: string; reason: string }[]>;
  debugDb(): Promise<Uint8Array>;
  token(role: Role): string;
  kill(signal?: NodeJS.Signals): Promise<void>;
  /** Stops the worker if it runs and starts it again on the same dir and port. */
  relaunch(opts?: { crashAt?: string }): Promise<void>;
  stop(): Promise<void>;
}

export const BENCH_TOKENS =
  'r:read:bench-read-token-0123456789\nw:write:bench-write-token-0123456789\na:admin:bench-admin-token-0123456789\n';

async function freePort(): Promise<number> {
  return new Promise((ok, ko) => {
    const s = createServer();
    s.once('error', ko);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });
}

/** Worker argv after the command; `crashAt` is per spawn (a relaunch without one must not crash again). */
export function workerArgs(o: { dir: string; bench?: boolean; crashAt?: string }): string[] {
  return [
    '--config-dir',
    o.dir,
    ...(o.bench === false ? [] : ['--bench']),
    ...(o.crashAt ? [`--crash-at=${o.crashAt}`] : []),
  ];
}

const readLines = async <T>(path: string): Promise<T[]> => {
  const text = await readFile(path, 'utf8').catch(() => '');
  return text
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as T);
};

/**
 * Writes config + 0600 secrets into `dir` and runs the worker as `restart: unless-stopped` would for the
 * planned exits: 75 to 78 relaunch at once, every other exit stays down until relaunch().
 */
export async function runHeadless(opts: RunHeadlessOpts): Promise<HeadlessHandle> {
  // built once by the vitest globalSetup (test/bench.global-setup.ts) when HEADLESS_BENCH is set
  if (!opts.worker && !existsSync(BUNDLE))
    throw new Error(`${BUNDLE} missing: run with HEADLESS_BENCH=1 (globalSetup builds it)`);
  const { dir } = opts;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const port = opts.port ?? opts.config.port ?? (await freePort());
  const config = { ...opts.config, port }; // keys left out take loadConfig defaults
  await writeFile(join(dir, 'config.json'), JSON.stringify(config, null, 2));
  for (const [name, content] of [
    ['password', opts.secrets.password],
    ['space.key', opts.secrets.spaceKeyB64],
    ['tokens', opts.secrets.tokens],
  ] as const) {
    const p = join(dir, name);
    await writeFile(p, content, { mode: 0o600 });
    await chmod(p, 0o600); // writeFile's mode applies only on creation
  }
  const tokens = new Map(
    opts.secrets.tokens
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [, role, t] = l.split(':');
        return [role as Role, t!];
      })
  );
  const base = `http://127.0.0.1:${port}`;
  const exitLog: ExitLine[] = [];
  let out = '';
  let proc!: ChildProcess;
  let exited!: Promise<number>;
  let args: string[] = [];
  let stopping = false;
  let relaunchTimer: NodeJS.Timeout | undefined;

  const spawnWorker = (crashAt: string | undefined) => {
    const [cmd, ...pre] = opts.worker ?? [process.execPath, BUNDLE];
    args = [...pre, ...workerArgs({ dir, bench: opts.bench, crashAt })];
    proc = spawn(cmd!, args, {
      cwd: PKG /* sql.js wasm: process.cwd()/node_modules (node-sqljs-adapter) */,
      env: { ...process.env, BUDGERO_ORIGIN: BENCH_ORIGIN },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const collect = (b: Buffer) => {
      out += b.toString();
      if (opts.echo) process.stderr.write(b);
    };
    proc.stdout!.on('data', collect);
    proc.stderr!.on('data', collect);
    exited = new Promise((r) =>
      proc.once('exit', (c, sig) => {
        const code = c ?? (sig === 'SIGKILL' ? 137 : 128);
        const info = readExitInfo(dir); // the worker clears it on its next start
        exitLog.push({
          ts: new Date().toISOString(),
          code,
          reason: info?.code === code ? info.reason : `exit_${code}`,
        });
        if (RELAUNCH.has(code) && !stopping)
          relaunchTimer = setTimeout(() => spawnWorker(undefined), 100);
        r(code);
      })
    );
  };
  spawnWorker(opts.crashAt);

  const get = async (path: string, role: Role = 'admin') =>
    fetch(base + path, {
      headers: { authorization: `Bearer ${tokens.get(role)}` },
      signal: AbortSignal.timeout(5000),
    });
  const status = async (): Promise<StatusBody> =>
    (await get('/v1/status')).json() as Promise<StatusBody>;
  const alive = () => proc.exitCode === null && proc.signalCode === null;

  const handle: HeadlessHandle = {
    get proc() {
      return proc;
    },
    port,
    spawnArgs: () => [...args],
    output: () => out,
    status,
    async waitState(state, timeoutMs) {
      const end = Date.now() + timeoutMs;
      let last: unknown;
      for (;;) {
        try {
          const s = await status();
          last = s;
          if (s.state === state) return;
        } catch (e) {
          last = (e as Error).message; // not listening yet / between relaunches
        }
        if (Date.now() > end)
          throw new Error(
            `headless: state ${state} not reached in ${timeoutMs} ms; last ${JSON.stringify(last)}`
          );
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    async waitExitCode(timeoutMs, since = exitLog.length) {
      if (exitLog.length > since) return exitLog[since]!.code;
      let t: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, ko) => {
        t = setTimeout(
          () => ko(new Error(`headless: worker still running after ${timeoutMs} ms`)),
          timeoutMs
        );
      });
      try {
        return await Promise.race([exited, timeout]);
      } finally {
        clearTimeout(t);
      }
    },
    exits: async () => [...exitLog],
    haltsLog: () => readLines<{ ts: string; reason: string }>(join(dir, 'halts.log')),
    async debugDb() {
      const res = await get('/v1/debug/db');
      if (res.status !== 200) throw new Error(`GET /v1/debug/db: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    token: (role) => tokens.get(role)!,
    async kill(signal = 'SIGKILL') {
      if (alive()) proc.kill(signal);
      await exited;
    },
    async relaunch(o = {}) {
      await handle.stop();
      stopping = false;
      spawnWorker(o.crashAt);
    },
    async stop() {
      stopping = true;
      clearTimeout(relaunchTimer);
      if (!alive()) return;
      proc.kill('SIGTERM');
      const code = await Promise.race([
        exited,
        new Promise<null>((r) => setTimeout(() => r(null), 10_000)),
      ]);
      if (code === null) {
        proc.kill('SIGKILL');
        await exited;
      }
    },
  };
  return handle;
}
