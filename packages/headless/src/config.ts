import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ConfigError } from './errors.js';
import { log } from './logging.js';
import { readJsonOrAbsent } from './platform/files.js';

export const DEFAULT_CONFIG_DIR = '/data';
export const DEFAULT_PORT = 8787;

/** `HEADLESS_CONFIG_DIR` over `/data`; a `--config-dir` flag wins over both (worker and init). */
export const envConfigDir = (env: NodeJS.ProcessEnv): string =>
  env.HEADLESS_CONFIG_DIR || DEFAULT_CONFIG_DIR;

export interface HeadlessConfig {
  url: string;
  user: string;
  spaceId: string;
  budgetId: number;
  /** No write routes and no mutation frame on the wire. Optional, default true. */
  readOnly: boolean;
  /** Opens the destructive op tier. Optional, default false. */
  allowDestructive: boolean;
  port: number;
}
export type Role = 'read' | 'write' | 'admin';
export interface Token {
  name: string;
  role: Role;
  token: string;
}
export interface Secrets {
  password: string;
  spaceKey: Uint8Array;
  tokens: Token[];
}

const RANK: Record<Role, number> = { read: 0, write: 1, admin: 2 };
export const roleAllows = (role: Role, need: Role): boolean => RANK[role] >= RANK[need];

const nonEmpty = (v: unknown) => typeof v === 'string' && v.length > 0;
export const validators: Record<keyof HeadlessConfig, (v: unknown) => boolean> = {
  url: (v) => {
    if (typeof v !== 'string') return false;
    try {
      const u = new URL(v);
      return ['http:', 'https:'].includes(u.protocol) && u.username === '' && u.password === '';
    } catch {
      return false;
    }
  },
  user: nonEmpty,
  spaceId: nonEmpty,
  budgetId: (v) => Number.isSafeInteger(v) && (v as number) >= 1,
  readOnly: (v) => typeof v === 'boolean',
  allowDestructive: (v) => typeof v === 'boolean',
  port: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 65535,
};

// read-only unless the operator opts in: a config written before writes existed keeps its behaviour
const DEFAULTS = { readOnly: true, allowDestructive: false, port: DEFAULT_PORT } as const;

function parseConfig(raw: unknown): HeadlessConfig {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    throw new ConfigError('config:config.json');
  const obj = raw as Record<string, unknown>;
  for (const k of Object.keys(obj))
    if (!Object.hasOwn(validators, k)) throw new ConfigError(`config:${k}`);
  for (const k of Object.keys(validators) as (keyof HeadlessConfig)[]) {
    if (k in DEFAULTS && obj[k] === undefined) continue;
    if (!validators[k](obj[k])) throw new ConfigError(`config:${k}`);
  }
  return { ...DEFAULTS, ...(obj as unknown as HeadlessConfig) };
}

/** Secret must be a regular file, mode exactly 0600, owned by `uid`. Returns its text. */
async function readSecret(dir: string, name: string, uid: number): Promise<string> {
  const path = join(dir, name);
  try {
    const st = await lstat(path);
    if (!st.isFile() || (st.mode & 0o777) !== 0o600 || st.uid !== uid) throw new Error('perm');
    return await readFile(path, 'utf8');
  } catch {
    throw new ConfigError(`config:${name}`);
  }
}

const TOKEN_LINE = /^([A-Za-z0-9_-]+):(read|write|admin):([A-Za-z0-9_-]{16,})$/;

function parseTokens(text: string): Token[] {
  const tokens: Token[] = [];
  for (const line of text.split('\n').map((l) => l.replace(/\r/g, ''))) {
    if (line.trim() === '') continue;
    const m = TOKEN_LINE.exec(line);
    if (!m || tokens.some((t) => t.name === m[1])) throw new ConfigError('config:tokens');
    tokens.push({ name: m[1]!, role: m[2] as Role, token: m[3]! });
  }
  if (tokens.length === 0) throw new ConfigError('config:tokens');
  return tokens;
}

export function parseSpaceKey(text: string): Uint8Array {
  const s = text.trim();
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new ConfigError('config:space.key');
  const bytes = Buffer.from(s, 'base64');
  if (bytes.length !== 32) throw new ConfigError('config:space.key');
  return new Uint8Array(bytes);
}

/**
 * Loads `config.json` plus the secret files `password`, `space.key`, `tokens` from `dir`.
 * Secrets must be regular files, mode 0600, owned by the uid the worker runs as, else `config:<file>`.
 */
export async function loadConfig(
  dir: string,
  uid: number
): Promise<{ config: HeadlessConfig; secrets: Secrets } | 'not_configured'> {
  let raw: unknown;
  try {
    raw = await readJsonOrAbsent<unknown>(join(dir, 'config.json'));
  } catch (e) {
    throw e instanceof ConfigError ? e : new ConfigError('config:config.json');
  }
  if (raw === undefined) return 'not_configured';
  const config = parseConfig(raw);
  const password = (await readSecret(dir, 'password', uid)).replace(/\r?\n$/, '');
  if (password === '') throw new ConfigError('config:password');
  const spaceKey = parseSpaceKey(await readSecret(dir, 'space.key', uid));
  const tokens = parseTokens(await readSecret(dir, 'tokens', uid));
  log('debug', 'config loaded', { ...config, url: new URL(config.url).origin }); // origin only: never userinfo
  return { config, secrets: { password, spaceKey, tokens } };
}
