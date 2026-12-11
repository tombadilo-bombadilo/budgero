import { open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { HaltReason } from '../exit-codes.js';
import { log } from '../logging.js';
import { appendLog } from './files.js';

/** Besides halts: counters the worker keeps across restarts (`apply_throw` = an exit 76). */
export type HaltLogReason = HaltReason | 'quarantine' | 'restore_inproc' | 'apply_throw';

export function recordHalt(dir: string, reason: HaltLogReason): Promise<void> {
  return appendLog(join(dir, 'halts.log'), { ts: new Date().toISOString(), reason });
}

export async function countHalts(
  dir: string,
  reason: HaltLogReason,
  windowMs: number,
  now = Date.now()
): Promise<number> {
  let text: string;
  try {
    text = await readFile(join(dir, 'halts.log'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw e;
  }
  let count = 0;
  let warned = false;
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const h = JSON.parse(line) as { ts: string; reason: string };
      if (h.reason === reason && Date.parse(h.ts) >= now - windowMs) count++;
    } catch {
      if (!warned) log('warn', 'halts.log: skipping malformed line');
      warned = true;
    }
  }
  return count;
}

export const RETENTION_MS = 30 * 86_400_000;

/** Drops lines older than 30 days and malformed ones; no rewrite when nothing goes. Call before any append. */
export async function trimHalts(dir: string, now = Date.now()): Promise<void> {
  const path = join(dir, 'halts.log');
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const kept = lines.filter((l) => {
    try {
      return Date.parse((JSON.parse(l) as { ts: string }).ts) >= now - RETENTION_MS;
    } catch {
      return false;
    }
  });
  if (kept.length === lines.length) return;
  const tmp = `${path}.tmp-${process.pid}`;
  try {
    const fh = await open(tmp, 'w');
    try {
      await fh.writeFile(kept.map((l) => `${l}\n`).join(''));
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
