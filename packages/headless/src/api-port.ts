import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { renameWithRetry } from './platform/files.js';

/** With `port: 0` the API binds a free port; a supervisor (the CLI) reads it from this file. */
export const API_PORT_FILE = 'api-port';

/** Atomic, mode 0600: a reader never sees a half-written number. */
export async function writeApiPort(dir: string, port: number): Promise<void> {
  const path = join(dir, API_PORT_FILE);
  const tmp = `${path}.tmp`;
  const fh = await open(tmp, 'w', 0o600);
  try {
    await fh.writeFile(`${port}\n`);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await renameWithRetry(tmp, path);
}

export async function clearApiPort(dir: string): Promise<void> {
  await rm(join(dir, API_PORT_FILE), { force: true });
}
