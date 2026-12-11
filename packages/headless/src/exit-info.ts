import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './logging.js';

/** Written just before the process exits; the next start reports it as /v1/status `last_exit`. */
export interface ExitInfo {
  code: number;
  reason: string;
  /** ISO time of the exit. */
  at: string;
  uptime_s: number;
  /** Outbox entries at the exit; -1 when the size could not be read. */
  outbox_size?: number;
}

// Sync and never throws: the caller exits right after, and a failed write must not prevent that.
export function writeExitInfo(dir: string, info: ExitInfo): void {
  try {
    writeFileSync(join(dir, 'exit-info'), JSON.stringify(info));
  } catch (err) {
    log('error', 'exit-info write failed', { err, reason: info.reason });
  }
}

export function clearExitInfo(dir: string): void {
  rmSync(join(dir, 'exit-info'), { force: true });
}

export function readExitInfo(dir: string): ExitInfo | undefined {
  try {
    const i = JSON.parse(readFileSync(join(dir, 'exit-info'), 'utf8')) as ExitInfo | null;
    // an old-format or garbage file reads as absent
    return typeof i?.code === 'number' && typeof i.at === 'string' ? i : undefined;
  } catch {
    return undefined;
  }
}
