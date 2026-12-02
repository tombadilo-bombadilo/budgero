import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Quarantine } from '../src/platform/quarantine.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bh-quar-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const e = (key: string, version: number | undefined) => ({
  key,
  version,
  error: { name: 'E', message: 'boom' },
  at: '2026-11-01T00:00:00Z',
});

describe('Quarantine', () => {
  it('upsert on an existing key keeps acked=true and resets covered=false', async () => {
    const q = new Quarantine(dir);
    await q.upsert(e('k', 5));
    await q.ack('k');
    await q.recomputeCovered(10);
    await q.upsert({ ...e('k', 12), error: { name: 'E2', message: 'again' } });
    const reloaded = new Quarantine(dir);
    await reloaded.load();
    expect(reloaded.entries()[0]).toMatchObject({
      key: 'k',
      acked: true,
      covered: false,
      version: 12,
      error: { name: 'E2' },
    });
  });

  it('recomputeCovered(10) marks version 7 covered, 11 not, undefined => none', async () => {
    const q = new Quarantine(dir);
    await q.upsert(e('a', 7));
    await q.upsert(e('b', 11));
    await q.upsert(e('c', undefined));
    await q.recomputeCovered(10);
    expect(Object.fromEntries(q.entries().map((x) => [x.key, x.covered]))).toEqual({
      a: true,
      b: false,
      c: false,
    });
    await q.recomputeCovered(undefined);
    expect(q.entries().every((x) => !x.covered)).toBe(true);
  });

  it('skipKeys excludes covered, and is cached until a change', async () => {
    const q = new Quarantine(dir);
    await q.upsert(e('a', 7));
    await q.upsert(e('b', 11));
    await q.recomputeCovered(10);
    const s1 = q.skipKeys();
    expect([...s1]).toEqual(['b']);
    expect(q.skipKeys()).toBe(s1);
    await q.ack('b');
    expect(q.skipKeys()).not.toBe(s1);
  });

  it('load rejects an entry without a string key => config:quarantine.json', async () => {
    await writeFile(join(dir, 'quarantine.json'), JSON.stringify({ entries: [{ version: 1 }] }));
    await expect(new Quarantine(dir).load()).rejects.toMatchObject({
      reason: 'config:quarantine.json',
    });
  });

  it('failures.pruneUpTo(bound) removes version <= bound', async () => {
    const q = new Quarantine(dir);
    await q.failures.upsert({ key: 'f1', version: 5, precedingVersion: 4 });
    await q.failures.upsert({ key: 'f2', version: 9, precedingVersion: 8 });
    await q.failures.upsert({ key: 'f3', version: 12, precedingVersion: 11 });
    await q.failures.pruneUpTo(9);
    expect([...q.failures.seed().keys()]).toEqual(['f3']);
    const reloaded = new Quarantine(dir);
    await reloaded.load();
    expect([...reloaded.failures.seed().keys()]).toEqual(['f3']);
    await reloaded.failures.remove('f3');
    await reloaded.failures.upsert({ key: 'f4', version: 20, precedingVersion: 19 });
    expect(reloaded.failures.seed().get('f4')).toEqual({ version: 20, precedingVersion: 19 });
  });

  it('failures.remove of an unknown key writes nothing; a known key still rewrites failures.json', async () => {
    const q = new Quarantine(dir);
    await q.failures.upsert({ key: 'f1', version: 5, precedingVersion: 4 });
    const file = join(dir, 'failures.json');
    const before = (await stat(file, { bigint: true })).mtimeNs;
    const writes = vi.spyOn(q.failuresChain, 'write');
    await q.failures.remove('never-failed');
    expect(writes).not.toHaveBeenCalled();
    expect((await stat(file, { bigint: true })).mtimeNs).toBe(before);
    await q.failures.remove('f1');
    expect(writes).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(file, 'utf8')).entries).toEqual([]);
  });
});
