import { readFileSync, rmSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from './errors.js';
import { log } from './logging.js';
import { FileChain } from './platform/files.js';

export interface LockMe {
  hostname: string;
  pid: number;
  now(): number;
  /** True only if `pid` is a running headless worker (a fresh container reuses pid numbers). */
  isAlive(pid: number): boolean;
  sleep(ms: number): Promise<void>;
  heartbeatMs?: number;
}
interface LockBody {
  hostname: string;
  pid: number;
  heartbeatAt: number;
}

const STALE_MS = 60_000;
const HEARTBEAT_MS = 15_000;
// Longer than STALE_MS: a replaced container's last heartbeat goes stale while we wait.
const WAIT_MS = 75_000;
const POLL_MS = 5_000;

export const realLockMe = (): LockMe => ({
  hostname: osHostname(),
  pid: process.pid,
  now: () => Date.now(),
  // A recreated container can keep the same hostname with fresh pid numbering, so a live pid
  // proves nothing: it must be a process running the worker bundle.
  isAlive: (pid) => {
    // Windows has no /proc: only "is that pid running" can be asked (pid reuse is rare on one machine)
    if (process.platform === 'win32') {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM'; // exists, owned by someone else
      }
    }
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8')
        .split('\0')
        .some((a) => a.endsWith('headless.mjs'));
    } catch {
      return false; // no such process
    }
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

function readLock(path: string): LockBody | undefined {
  try {
    const b = JSON.parse(readFileSync(path, 'utf8')) as LockBody;
    return typeof b.hostname === 'string' &&
      typeof b.pid === 'number' &&
      typeof b.heartbeatAt === 'number'
      ? b
      : undefined;
  } catch {
    return undefined; // absent or corrupt: nobody holds it
  }
}

/** One worker per config dir. Hostname is part of the identity: containers sharing a bind have separate pid namespaces. */
export async function acquireWorkerLock(
  dir: string,
  me: LockMe
): Promise<{ release(): Promise<void>; stopHeartbeat(): void }> {
  const path = join(dir, 'worker.lock');
  const blocked = (): LockBody | undefined => {
    const cur = readLock(path);
    if (!cur) return undefined;
    const ours = cur.hostname === me.hostname && cur.pid === me.pid;
    const deadLocal = cur.hostname === me.hostname && !me.isAlive(cur.pid);
    return !ours && !deadLocal && me.now() - cur.heartbeatAt <= STALE_MS ? cur : undefined;
  };
  // A holder that stops heartbeating (replaced container, killed worker) goes stale within STALE_MS: wait for it.
  for (const start = me.now(); blocked();) {
    if (me.now() - start >= WAIT_MS) throw new ConfigError('config:locked');
    await me.sleep(POLL_MS);
  }
  const chain = new FileChain(path);
  let released = false;
  const removeIfOurs = () => {
    const now = readLock(path);
    if (now?.hostname === me.hostname && now.pid === me.pid) rmSync(path, { force: true });
  };
  const beat = () =>
    chain.write({ hostname: me.hostname, pid: me.pid, heartbeatAt: me.now() } satisfies LockBody);
  try {
    await beat();
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    // the first write in the dir: unwritable is a config problem (often a bind mount), not a crash
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      log('error', `cannot write ${dir} (running as uid ${process.getuid?.()}): ${code}`);
      throw new ConfigError('config:dir');
    }
    throw e;
  }
  let inFlight = false; // a slow disk must not queue up writes
  const timer = setInterval(() => {
    if (inFlight || released) return;
    inFlight = true;
    void beat()
      .catch(() => {})
      .finally(() => {
        inFlight = false;
        if (released) removeIfOurs(); // a heartbeat that landed after release() must not leave a fresh lock behind
      });
  }, me.heartbeatMs ?? HEARTBEAT_MS);
  timer.unref();
  return {
    stopHeartbeat: () => clearInterval(timer),
    /** Removes the file now and again once a heartbeat in flight has landed; resolves when no write is pending. */
    release() {
      released = true;
      clearInterval(timer);
      removeIfOurs();
      return chain.settled().then(removeIfOurs);
    },
  };
}
