import { open, readFile, rename, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { ConfigError } from '../errors.js';

/** One instance per durable file: serialised atomic writes (tmp -> fsync -> rename -> fsync dir). */
export class FileChain {
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly path: string,
    private readonly mode = 0o666
  ) {}

  async write(json: unknown): Promise<void> {
    // async: serialisation errors reject, not throw
    const data = JSON.stringify(json, null, 0); // snapshot at call time
    const run = this.tail.then(() => this.atomicWrite(data));
    this.tail = run.catch(() => {}); // a failed write must not poison the chain
    return await run;
  }

  settled(): Promise<void> {
    return this.tail;
  }

  private async atomicWrite(data: string): Promise<void> {
    const tmp = `${this.path}.tmp-${randomBytes(6).toString('hex')}`;
    try {
      const fh = await open(tmp, 'w', this.mode);
      try {
        await fh.writeFile(data);
        await fh.sync();
      } finally {
        await fh.close();
      }
      await renameWithRetry(tmp, this.path);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    await syncDir(dirname(this.path));
  }
}

const isWindows = (): boolean => process.platform === 'win32';

/**
 * fsync the directory so the rename is durable. Windows cannot open a directory as a file
 * (EPERM/EISDIR); there NTFS journals the rename itself, so the step is skipped.
 */
export async function syncDir(dir: string): Promise<void> {
  if (isWindows()) return;
  const dh = await open(dir, 'r');
  try {
    await dh.sync();
  } finally {
    await dh.close();
  }
}

/**
 * On Windows a rename over a file that another process (an indexer or antivirus, or our own
 * reader) has open fails with EPERM/EBUSY/EACCES for a moment: retry briefly. Elsewhere rename is atomic.
 */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      const transient = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
      if (!isWindows() || !transient || attempt >= 9) throw e;
      await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
    }
  }
}

export async function appendLog(path: string, line: object): Promise<void> {
  const fh = await open(path, 'a');
  try {
    await fh.write(`${JSON.stringify(line)}\n`);
    await fh.sync();
  } finally {
    await fh.close();
  }
}

export async function readJsonOrAbsent<T>(path: string): Promise<T | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ConfigError(`config:${basename(path)}`);
  }
}
