import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileChain, appendLog, readJsonOrAbsent } from '../src/platform/files.js';
import { ConfigError } from '../src/errors.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bh-files-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('FileChain', () => {
  it('write twice concurrently => file holds the second content and no temp file remains', async () => {
    const p = join(dir, 'state.json');
    const chain = new FileChain(p);
    const a = chain.write({ v: 1 });
    const b = chain.write({ v: 2 });
    await Promise.all([a, b]);
    await chain.settled();
    expect(JSON.parse(await readFile(p, 'utf8'))).toEqual({ v: 2 });
    expect((await readdir(dir)).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });

  it('snapshots content at call time', async () => {
    const p = join(dir, 's.json');
    const chain = new FileChain(p);
    const obj = { v: 1 };
    const w = chain.write(obj);
    obj.v = 99;
    await w;
    expect(JSON.parse(await readFile(p, 'utf8'))).toEqual({ v: 1 });
  });

  it('settled() resolves after the last write', async () => {
    const p = join(dir, 'x.json');
    const chain = new FileChain(p);
    void chain.write({ n: 1 });
    void chain.write({ n: 2 });
    void chain.write({ n: 3 });
    await chain.settled();
    expect(JSON.parse(await readFile(p, 'utf8'))).toEqual({ n: 3 });
  });

  it('serialisation error rejects', async () => {
    const chain = new FileChain(join(dir, 'x.json'));
    await expect(chain.write(1n as unknown)).rejects.toThrow();
  });

  it('an I/O failure rejects, leaves no temp file, and the chain stays usable', async () => {
    const bad = join(dir, 'target');
    await mkdir(bad); // rename file onto a directory fails inside atomicWrite
    const chain = new FileChain(bad);
    await expect(chain.write({ a: 1 })).rejects.toThrow();
    expect((await readdir(dir)).filter((f) => f.includes('.tmp-'))).toEqual([]);
    await rm(bad, { recursive: true });
    await chain.write({ ok: true });
    expect(JSON.parse(await readFile(bad, 'utf8'))).toEqual({ ok: true });
  });
});

describe('appendLog', () => {
  it('appends one JSON per line', async () => {
    const p = join(dir, 'log.jsonl');
    await appendLog(p, { a: 1 });
    await appendLog(p, { b: 2 });
    expect(await readFile(p, 'utf8')).toBe('{"a":1}\n{"b":2}\n');
  });
});

describe('readJsonOrAbsent', () => {
  it('returns undefined when absent', async () => {
    expect(await readJsonOrAbsent(join(dir, 'nope.json'))).toBeUndefined();
  });
  it('parses valid json', async () => {
    const p = join(dir, 'ok.json');
    await writeFile(p, '{"a":1}');
    expect(await readJsonOrAbsent(p)).toEqual({ a: 1 });
  });
  it('rejects with config:<name> on invalid json', async () => {
    const p = join(dir, 'quarantine.json');
    await writeFile(p, '{');
    const err = (await readJsonOrAbsent(p).catch((e) => e)) as ConfigError;
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.reason).toBe('config:quarantine.json');
  });
});
