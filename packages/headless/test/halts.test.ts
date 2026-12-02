import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, appendFile, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordHalt, countHalts, trimHalts } from '../src/platform/halts.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bh-halts-'));
});
let out: string[];
beforeEach(() => {
  out = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => {
    out.push(s);
    return true;
  }) as never);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('halts', () => {
  it('countHalts counts only lines inside the window', async () => {
    const now = Date.parse('2026-11-25T12:00:00Z');
    const line = (ts: number, reason: string) =>
      `${JSON.stringify({ ts: new Date(ts).toISOString(), reason })}\n`;
    await appendFile(
      join(dir, 'halts.log'),
      `${line(now - 3_600_000, 'restore_loop') + line(now - 60_000, 'restore_loop') + line(now - 60_000, 'quarantine')}garbage\n`
    );
    expect(await countHalts(dir, 'restore_loop', 600_000, now)).toBe(1);
    expect(await countHalts(dir, 'restore_loop', 7_200_000, now)).toBe(2);
    expect(out.filter((l) => l.includes('malformed')).length).toBe(2); // once per call
  });

  it('recordHalt appends and a missing log counts 0', async () => {
    expect(await countHalts(dir, 'quarantine', 60_000)).toBe(0);
    await recordHalt(dir, 'quarantine');
    expect(await countHalts(dir, 'quarantine', 60_000)).toBe(1);
  });
});

describe('trimHalts', () => {
  const now = Date.parse('2026-11-26T12:00:00Z');
  const line = (ageDays: number, reason = 'quarantine') =>
    `${JSON.stringify({ ts: new Date(now - ageDays * 86_400_000).toISOString(), reason })}\n`;

  it('removes 31-day lines and malformed ones, keeps the rest byte-identical', async () => {
    const keep = line(29) + line(1, 'restore_loop');
    await writeFile(join(dir, 'halts.log'), `${line(31)}garbage\n${keep}`);
    await trimHalts(dir, now);
    expect(await readFile(join(dir, 'halts.log'), 'utf8')).toBe(keep);
  });

  it('does not rewrite (same inode) when nothing to remove, and tolerates a missing file', async () => {
    await trimHalts(dir, now);
    await writeFile(join(dir, 'halts.log'), line(29) + line(0));
    const before = (await stat(join(dir, 'halts.log'))).ino;
    await trimHalts(dir, now);
    expect((await stat(join(dir, 'halts.log'))).ino).toBe(before);
  });
});
