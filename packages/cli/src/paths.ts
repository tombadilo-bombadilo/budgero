import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_PROFILE = 'default';
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** `$BUDGERO_HOME`, else `%APPDATA%\budgero` on Windows, else `$XDG_CONFIG_HOME/budgero` or `~/.config/budgero`. */
export function budgeroHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.BUDGERO_HOME) return env.BUDGERO_HOME;
  if (process.platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'budgero');
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'budgero');
}

export function checkProfileName(name: string): string {
  if (!PROFILE_NAME.test(name))
    throw new UsageError(`invalid profile name "${name}" (letters, digits, _ and -, max 64)`);
  return name;
}

export function profileDir(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(budgeroHome(env), 'profiles', checkProfileName(name));
}

/** Creates `dir` (and parents) with mode 0700; tightens an existing one. */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(dir, 0o700);
}

/** Atomic write (temp file + rename) with mode 0600: the headless worker refuses secrets with any other mode. */
export function writePrivateFile(path: string, data: string): void {
  ensurePrivateDir(dirname(path));
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data, { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(tmp, 0o600); // umask can only drop bits, but be exact
  renameSync(tmp, path);
}

export function readTextOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

export function readJsonOrUndefined<T>(path: string): T | undefined {
  const text = readTextOrUndefined(path);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

/** A mistake in how the command was called: printed without a stack, exit code 2. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** A failure the user can act on: printed without a stack, exit code 1. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly hint?: string
  ) {
    super(message);
    this.name = 'CliError';
  }
}
