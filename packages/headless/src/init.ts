import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { envConfigDir, parseSpaceKey, validators } from './config.js';

export interface InitIo {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  isTTY: boolean;
  uid: number;
  env: NodeJS.ProcessEnv;
}

const USAGE =
  'usage: init --url <server api url> --user <login> --space-id <id> --budget-id <n> [--port <n>] [--config-dir <dir>] [--force]';
const FILES = ['config.json', 'password', 'space.key', 'tokens'];
const VALUE_FLAGS: Record<string, string> = {
  '--url': 'url',
  '--user': 'user',
  '--space-id': 'spaceId',
  '--budget-id': 'budgetId',
  '--port': 'port',
  '--config-dir': 'dir',
};

/** Reads password then space key: echo off on a TTY, otherwise the first two lines of stdin. */
async function readSecrets(io: InitIo): Promise<[string, string] | undefined> {
  const muted = new Writable({ write: (_c, _e, cb) => cb() }); // swallows the TTY echo
  const rl = createInterface({
    input: io.stdin,
    output: muted,
    terminal: io.isTTY,
    crlfDelay: Infinity,
  });
  rl.on('SIGINT', () => rl.close()); // raw TTY mode: Ctrl-C ends input (exit 2) instead of pausing
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (prompt: string) => {
    if (io.isTTY) io.stderr.write(`${prompt}: `);
    const r = await lines.next();
    if (io.isTTY) io.stderr.write('\n');
    return r.done ? undefined : r.value;
  };
  try {
    const password = await ask('Budgero password');
    const key = password === undefined ? undefined : await ask('space.key (base64)');
    return key === undefined ? undefined : [password!, key];
  } finally {
    rl.close();
  }
}

/** `init`: writes config.json and the 0600 secrets. Exit 0 ok, 2 invalid input or unwritable dir, 3 exists. */
export async function runInit(argv: string[], io: InitIo): Promise<number> {
  const bad = (msg: string) => {
    io.stderr.write(`init: ${msg}\n${USAGE}\n`);
    return 2;
  };
  const f: Record<string, string> = {};
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i]!.split(/=(.*)/s, 2) as [string, string | undefined];
    if (flag === '--force') force = true;
    else if (VALUE_FLAGS[flag]) {
      const v = inline ?? argv[++i];
      if (!v || v.startsWith('--')) return bad(`${flag} needs a value`);
      f[VALUE_FLAGS[flag]] = v;
    } else return bad(`unknown argument: ${flag}`);
  }
  const int = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : NaN);
  const config: Record<string, unknown> = {
    url: f.url,
    user: f.user,
    spaceId: f.spaceId,
    budgetId: int(f.budgetId),
  };
  if (f.port !== undefined) config.port = int(f.port);
  for (const [k, v] of Object.entries(config))
    if (!validators[k as keyof typeof validators](v)) return bad(`invalid or missing ${k}`);
  // port 0 (a free loopback port) is for a local supervisor that reads api-port, not a container
  if (config.port === 0) return bad('invalid or missing port');
  const dir = f.dir ?? envConfigDir(io.env);

  if (!force) {
    const found = FILES.find((n) => existsSync(join(dir, n)));
    if (found) {
      io.stderr.write(`init: ${join(dir, found)} exists (use --force to replace)\n`);
      return 3;
    }
  }

  const secrets = await readSecrets(io);
  if (!secrets) return bad('expected two lines on stdin: password, then space key');
  const [password] = secrets;
  const key = secrets[1].trim();
  if (password === '') return bad('empty password');
  try {
    parseSpaceKey(key);
  } catch {
    return bad('space key must be base64 of exactly 32 bytes');
  }

  const token = () => randomBytes(32).toString('hex');
  const readToken = token();
  const contents: Record<string, string> = {
    password: `${password}\n`,
    'space.key': `${key}\n`,
    tokens: `reader:read:${readToken}\nadmin:admin:${token()}\n`,
    'config.json': `${JSON.stringify(config)}\n`, // last: never points at missing secrets
  };
  let tmp = '';
  const created: string[] = [];
  try {
    await mkdir(dir, { recursive: true });
    for (const [name, text] of Object.entries(contents)) {
      tmp = join(dir, `.${name}.tmp.${process.pid}`);
      await rm(tmp, { force: true }); // a stale temp (container pid is often 1) or a symlink: never followed
      await writeFile(tmp, text, { mode: 0o600, flag: 'wx' });
      await chmod(tmp, 0o600); // umask may have narrowed the mode; never widened
      const final = join(dir, name);
      if (!existsSync(final)) created.push(final);
      await rename(tmp, final);
    }
  } catch (e) {
    // secrets without config.json would make the next run exit 3: undo what this run created
    for (const p of [tmp, ...created]) if (p) await rm(p, { force: true }).catch(() => {});
    const code = (e as NodeJS.ErrnoException).code ?? String(e);
    io.stderr.write(`init: cannot write ${dir} (running as uid ${io.uid}): ${code}\n`);
    return 2;
  }
  io.stderr.write(`init: wrote ${dir}. Read token on stdout; it is not shown again.\n`);
  io.stdout.write(`${readToken}\n`);
  return 0;
}
