import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { runInit } from '../src/init.js';

const uid = process.getuid!();
const KEY = randomBytes(32).toString('base64');
const FILES = ['config.json', 'password', 'space.key', 'tokens'];
const FLAGS = [
  '--url',
  'http://server:3001/api/v1',
  '--user',
  'u',
  '--space-id',
  's',
  '--budget-id',
  '1',
];

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    chmodSync(d, 0o700);
    rmSync(d, { recursive: true, force: true });
  }
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'hl-init-'));
  dirs.push(d);
  return d;
};

async function run(argv: string[], input = `pw\n${KEY}\n`) {
  const out: string[] = [];
  const err: string[] = [];
  const sink = (acc: string[]) => {
    const s = new PassThrough();
    s.on('data', (c: Buffer) => acc.push(c.toString()));
    return s;
  };
  const code = await runInit(argv, {
    stdin: Readable.from([input]),
    stdout: sink(out),
    stderr: sink(err),
    isTTY: false,
    uid,
    env: {},
  });
  return { code, stdout: out.join(''), stderr: err.join('') };
}
const sums = (d: string) =>
  FILES.map((f) =>
    createHash('sha256')
      .update(readFileSync(join(d, f)))
      .digest('hex')
  );

describe('init', () => {
  it('writes four files that loadConfig accepts', async () => {
    const d = tmp();
    expect((await run([...FLAGS, '--config-dir', d])).code).toBe(0);
    const r = await loadConfig(d, uid);
    if (r === 'not_configured') throw new Error('not configured');
    expect(r.config).toEqual({
      url: 'http://server:3001/api/v1',
      auth: 'password',
      user: 'u',
      spaceId: 's',
      budgetId: 1,
      readOnly: true, // init never asks about writes: the defaults apply
      allowDestructive: false,
      port: 8787,
    });
    expect(r.secrets.password).toBe('pw');
    expect(Buffer.from(r.secrets.spaceKey).toString('base64')).toBe(KEY);
    expect(r.secrets.tokens.map((t) => t.role)).toEqual(['read', 'admin']);
    expect(r.secrets.tokens.map((t) => t.name)).toEqual(['reader', 'admin']);
    expect(readdirSync(d).sort()).toEqual([...FILES].sort()); // no temp files left
  });

  it('stdout is exactly the read token', async () => {
    const d = tmp();
    const { stdout } = await run([...FLAGS, '--config-dir', d]);
    expect(stdout).toMatch(/^[0-9a-f]{64}\n$/);
    expect(readFileSync(join(d, 'tokens'), 'utf8')).toContain(`reader:read:${stdout.trim()}\n`);
  });

  it('secrets never reach stdout or stderr', async () => {
    const d = tmp();
    const { stdout, stderr } = await run([...FLAGS, '--config-dir', d], `s3cretpw\n${KEY}\n`);
    for (const s of ['s3cretpw', KEY]) {
      expect(stdout).not.toContain(s);
      expect(stderr).not.toContain(s);
    }
  });

  it('modes 0600', async () => {
    const d = tmp();
    await run([...FLAGS, '--config-dir', d]);
    for (const f of FILES) expect(statSync(join(d, f)).mode & 0o777).toBe(0o600);
  });

  it('second run without --force ⇒ 3, files unchanged', async () => {
    const d = tmp();
    await run([...FLAGS, '--config-dir', d]);
    const before = sums(d);
    const r = await run([...FLAGS, '--config-dir', d]);
    expect(r.code).toBe(3);
    expect(r.stdout).toBe('');
    expect(sums(d)).toEqual(before);
  });

  it('--force replaces', async () => {
    const d = tmp();
    const a = await run([...FLAGS, '--config-dir', d]);
    const b = await run([...FLAGS, '--config-dir', d, '--force']);
    expect(b.code).toBe(0);
    expect(b.stdout).not.toBe(a.stdout);
    expect(readFileSync(join(d, 'tokens'), 'utf8')).toContain(b.stdout.trim());
  });

  it('config dir from HEADLESS_CONFIG_DIR, created if missing', async () => {
    const d = join(tmp(), 'a', 'b');
    const code = await runInit(FLAGS, {
      stdin: Readable.from([`pw\n${KEY}\n`]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      isTTY: false,
      uid,
      env: { HEADLESS_CONFIG_DIR: d },
    });
    expect(code).toBe(0);
    expect(readdirSync(d).sort()).toEqual([...FILES].sort());
  });

  it.each([
    ['space key of 31 bytes', FLAGS, `pw\n${randomBytes(31).toString('base64')}\n`],
    ['missing space key line', FLAGS, 'pw\n'],
    ['empty password', FLAGS, `\n${KEY}\n`],
    ['budget-id 0', [...FLAGS, '--budget-id', '0'], undefined],
    ['url with userinfo', [...FLAGS, '--url', 'http://a:b@server/api/v1'], undefined],
    ['port 0', [...FLAGS, '--port', '0'], undefined],
    ['missing --user', FLAGS.slice(0, 2).concat(FLAGS.slice(4)), undefined],
    ['unknown flag', [...FLAGS, '--nope'], undefined],
    [
      '--user followed by --force',
      [...FLAGS.slice(0, 2), '--user', '--force', ...FLAGS.slice(4)],
      undefined,
    ],
    ['--config-dir last with no value', [...FLAGS], undefined, true],
  ])('%s ⇒ 2, nothing written', async (_n, argv, input, bareDir?: boolean) => {
    const d = tmp();
    const r = await run(bareDir ? [...argv, '--config-dir'] : [...argv, '--config-dir', d], input);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(readdirSync(d)).toEqual([]);
  });

  it('a stale or symlinked temp file is replaced, never followed', async () => {
    const d = tmp();
    const target = join(tmp(), 'victim');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(d, `.password.tmp.${process.pid}`));
    expect((await run([...FLAGS, '--config-dir', d])).code).toBe(0);
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(readFileSync(join(d, 'password'), 'utf8')).toBe('pw\n');
    expect(readdirSync(d).sort()).toEqual([...FILES].sort());
  });

  it('a write failing partway removes the files this run created, and only those', async () => {
    const d = tmp();
    writeFileSync(join(d, 'tokens'), 'old'); // existed before this run: not its to remove
    mkdirSync(join(d, 'config.json')); // rename onto a directory fails on the last file
    const r = await run([...FLAGS, '--config-dir', d, '--force']);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(readdirSync(d).sort()).toEqual(['config.json', 'tokens']);
    expect(readFileSync(join(d, 'tokens'), 'utf8')).not.toBe('');
  });

  it.skipIf(uid === 0)('unwritable dir ⇒ 2, stderr names the dir and "uid"', async () => {
    const d = tmp();
    chmodSync(d, 0o500);
    const r = await run([...FLAGS, '--config-dir', d]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(d);
    expect(r.stderr).toContain(`uid ${uid}`);
    expect(r.stderr).not.toMatch(/\n\s+at /); // no stack trace
  });
});
