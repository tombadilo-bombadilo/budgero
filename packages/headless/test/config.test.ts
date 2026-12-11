import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, roleAllows } from '../src/config.js';
import { ConfigError } from '../src/errors.js';
import { log } from '../src/logging.js';

vi.mock('../src/logging.js', () => ({ log: vi.fn() }));

const uid = process.getuid!();
const KEY = Buffer.alloc(32, 7).toString('base64');
const TOK_A = `alice:admin:${'a'.repeat(20)}`;
const TOK_B = `bob:read:${'b'.repeat(20)}`;
const GOOD = { url: 'https://b.example', user: 'u', spaceId: 's1', budgetId: 3 };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bh-config-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function secret(name: string, content: string, mode = 0o600) {
  await writeFile(join(dir, name), content, { mode });
  await chmod(join(dir, name), mode);
}
async function setup(cfg: unknown = GOOD) {
  await writeFile(join(dir, 'config.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
  await secret('password', 'pw');
  await secret('space.key', KEY);
  await secret('tokens', `${TOK_A}\n${TOK_B}\n`);
}
async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as ConfigError).reason;
  }
  throw new Error('did not throw');
}

describe('loadConfig', () => {
  it('missing config.json => not_configured', async () => {
    expect(await loadConfig(dir, uid)).toBe('not_configured');
  });
  it('valid dir loads; port absent => 8787', async () => {
    await setup();
    const r = await loadConfig(dir, uid);
    if (r === 'not_configured') throw new Error('unexpected');
    expect(r.config).toEqual({
      ...GOOD,
      auth: 'password',
      readOnly: true,
      allowDestructive: false,
      port: 8787,
    });
    expect(r.secrets.spaceKey).toHaveLength(32);
    expect(r.secrets.tokens.map((t) => t.name)).toEqual(['alice', 'bob']);
  });
  it('port "8787" string => config:port', async () => {
    await setup({ ...GOOD, port: '8787' });
    expect(await reason(loadConfig(dir, uid))).toBe('config:port');
  });
  it('readOnly and allowDestructive given => loaded as written', async () => {
    await setup({ ...GOOD, readOnly: false, allowDestructive: true });
    const r = await loadConfig(dir, uid);
    if (r === 'not_configured') throw new Error('unexpected');
    expect(r.config).toMatchObject({ readOnly: false, allowDestructive: true });
  });
  it.each(['readOnly', 'allowDestructive'])('non-boolean %s => config:<key>', async (key) => {
    await setup({ ...GOOD, [key]: 'false' });
    expect(await reason(loadConfig(dir, uid))).toBe(`config:${key}`);
  });
  it('unknown key => config:<key>', async () => {
    await setup({ ...GOOD, extra: 1 });
    expect(await reason(loadConfig(dir, uid))).toBe('config:extra');
  });
  it('url ftp:// => config:url', async () => {
    await setup({ ...GOOD, url: 'ftp://x' });
    expect(await reason(loadConfig(dir, uid))).toBe('config:url');
  });
  it('url with credentials => config:url', async () => {
    await setup({ ...GOOD, url: 'https://user:pass@b.example' });
    expect(await reason(loadConfig(dir, uid))).toBe('config:url');
  });
  it('debug log carries only the url origin', async () => {
    await setup({ ...GOOD, url: 'https://b.example/path?x=1' });
    await loadConfig(dir, uid);
    const fields = vi.mocked(log).mock.calls.at(-1)![2] as Record<string, unknown>;
    expect(fields.url).toBe('https://b.example');
    expect(JSON.stringify(fields)).not.toContain('@');
  });
  it('config.json is a directory => config:config.json', async () => {
    await mkdir(join(dir, 'config.json'));
    expect(await reason(loadConfig(dir, uid))).toBe('config:config.json');
  });
  it('budgetId 1.5 => config:budgetId', async () => {
    await setup({ ...GOOD, budgetId: 1.5 });
    expect(await reason(loadConfig(dir, uid))).toBe('config:budgetId');
  });
  it('unparsable config.json => ConfigError config:*', async () => {
    await setup('{nope');
    expect(await reason(loadConfig(dir, uid))).toMatch(/^config:/);
  });
  it('password mode 0644 => config:password', async () => {
    await setup();
    await chmod(join(dir, 'password'), 0o644);
    expect(await reason(loadConfig(dir, uid))).toBe('config:password');
  });
  it('password owned by another uid => config:password', async () => {
    await setup();
    expect(await reason(loadConfig(dir, uid + 1))).toBe('config:password');
  });
  describe('on win32 (no POSIX modes or uids)', () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    beforeEach(() => Object.defineProperty(process, 'platform', { ...real, value: 'win32' }));
    afterEach(() => Object.defineProperty(process, 'platform', real));
    it('skips the mode and owner checks', async () => {
      await setup();
      await chmod(join(dir, 'password'), 0o644);
      const r = await loadConfig(dir, undefined);
      expect(r).not.toBe('not_configured');
    });
    it('still refuses a secret that is not a regular file', async () => {
      await setup();
      await rm(join(dir, 'password'));
      await mkdir(join(dir, 'password'));
      expect(await reason(loadConfig(dir, undefined))).toBe('config:password');
    });
  });
  it('password trailing newline stripped', async () => {
    await setup();
    await secret('password', 'pw\n');
    const r = await loadConfig(dir, uid);
    expect(r !== 'not_configured' && r.secrets.password).toBe('pw');
  });
  it('missing secret => config:<secret>', async () => {
    await setup();
    await rm(join(dir, 'tokens'));
    expect(await reason(loadConfig(dir, uid))).toBe('config:tokens');
  });
  it('space.key not base64 / wrong length => config:space.key', async () => {
    await setup();
    await secret('space.key', '!!!notbase64!!!');
    expect(await reason(loadConfig(dir, uid))).toBe('config:space.key');
    await secret('space.key', Buffer.alloc(16).toString('base64'));
    expect(await reason(loadConfig(dir, uid))).toBe('config:space.key');
  });
  it('tokens with CRLF and trailing blank line => 2 tokens', async () => {
    await setup();
    await secret('tokens', `${TOK_A}\r\n${TOK_B}\r\n\r\n`);
    const r = await loadConfig(dir, uid);
    expect(r !== 'not_configured' && r.secrets.tokens).toHaveLength(2);
  });
  it('token role "root" => config:tokens', async () => {
    await setup();
    await secret('tokens', `eve:root:${'c'.repeat(20)}`);
    expect(await reason(loadConfig(dir, uid))).toBe('config:tokens');
  });
  it('duplicate token names => config:tokens', async () => {
    await setup();
    await secret('tokens', `${TOK_A}\nalice:read:${'d'.repeat(20)}`);
    expect(await reason(loadConfig(dir, uid))).toBe('config:tokens');
  });
});

describe('loadConfig, auth: accessKey', () => {
  const KEYCFG = { url: 'https://b.example', auth: 'accessKey', spaceId: 's1', budgetId: 3 };
  const ACCESS = `bgk_${Buffer.alloc(32, 9).toString('base64url')}`;
  async function keySetup(cfg: unknown = KEYCFG, key = `${ACCESS}\n`) {
    await writeFile(join(dir, 'config.json'), JSON.stringify(cfg));
    await secret('access.key', key);
    await secret('space.key', KEY);
    await secret('tokens', `${TOK_A}\n`);
  }

  it('loads access.key (newline stripped), no user, no password file', async () => {
    await keySetup();
    const r = await loadConfig(dir, uid);
    if (r === 'not_configured') throw new Error('unexpected');
    expect(r.config).toMatchObject({ auth: 'accessKey', port: 8787 });
    expect(r.config.user).toBeUndefined();
    expect(r.secrets.accessKey).toBe(ACCESS);
    expect(r.secrets.password).toBeUndefined();
  });
  it('a user next to auth: accessKey => config:user', async () => {
    await keySetup({ ...KEYCFG, user: 'u' });
    expect(await reason(loadConfig(dir, uid))).toBe('config:user');
  });
  it('auth "token" => config:auth', async () => {
    await keySetup({ ...KEYCFG, auth: 'token' });
    expect(await reason(loadConfig(dir, uid))).toBe('config:auth');
  });
  it('access.key missing, mode 0644, other owner, or not bgk_ => config:access.key', async () => {
    await writeFile(join(dir, 'config.json'), JSON.stringify(KEYCFG));
    await secret('space.key', KEY);
    await secret('tokens', `${TOK_A}\n`);
    expect(await reason(loadConfig(dir, uid))).toBe('config:access.key');
    await secret('access.key', ACCESS, 0o644);
    expect(await reason(loadConfig(dir, uid))).toBe('config:access.key');
    await secret('access.key', ACCESS);
    expect(await reason(loadConfig(dir, uid + 1))).toBe('config:access.key');
    await secret('access.key', 'pw');
    expect(await reason(loadConfig(dir, uid))).toBe('config:access.key');
    await secret('access.key', ACCESS.slice(0, 20));
    expect(await reason(loadConfig(dir, uid))).toBe('config:access.key');
  });
  it('password mode still needs a user', async () => {
    await setup({ url: 'https://b.example', auth: 'password', spaceId: 's1', budgetId: 3 });
    expect(await reason(loadConfig(dir, uid))).toBe('config:user');
  });
  it('port 0 is accepted (free port), -1 and 65536 are not', async () => {
    await keySetup({ ...KEYCFG, port: 0 });
    const r = await loadConfig(dir, uid);
    expect(r !== 'not_configured' && r.config.port).toBe(0);
    for (const port of [-1, 65536]) {
      await keySetup({ ...KEYCFG, port });
      expect(await reason(loadConfig(dir, uid))).toBe('config:port');
    }
  });
});

describe('roleAllows', () => {
  it('admin ⊇ write ⊇ read', () => {
    expect(roleAllows('admin', 'write')).toBe(true);
    expect(roleAllows('write', 'read')).toBe(true);
    expect(roleAllows('read', 'write')).toBe(false);
    expect(roleAllows('write', 'admin')).toBe(false);
  });
});
