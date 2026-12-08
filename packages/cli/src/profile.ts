import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { PairingBundle } from './pairing.js';
import {
  budgeroHome,
  CliError,
  ensurePrivateDir,
  profileDir,
  readJsonOrUndefined,
  readTextOrUndefined,
  writePrivateFile,
} from './paths.js';

/** What the CLI keeps about a connection next to the headless config (the worker never reads it). */
export interface ProfileMeta {
  apiUrl: string;
  spaceId: string;
  spaceName: string;
  budgetId: number;
  budgetName: string;
  keyName: string;
  accessKeyId?: string;
  rights: 'read' | 'write';
  allowDestructive: boolean;
  connectedAt: string;
}

/** The headless `config.json` (contract section 3): auth by access key, a free port. */
export interface WorkerConfig {
  url: string;
  auth: 'accessKey';
  spaceId: string;
  budgetId: number;
  readOnly: boolean;
  allowDestructive: boolean;
  port: 0;
}

export const FILES = {
  config: 'config.json',
  accessKey: 'access.key',
  spaceKey: 'space.key',
  tokens: 'tokens',
  meta: 'profile.json',
  apiPort: 'api-port',
  supervisor: 'supervisor.json',
  log: 'worker.log',
} as const;

/** Writes a fresh profile. An existing profile dir is cleared first: its local DB belongs to the old key. */
export function writeProfile(
  name: string,
  bundle: PairingBundle,
  apiUrl: string,
  accessKeyId: string | undefined
): { dir: string; meta: ProfileMeta } {
  const dir = profileDir(name);
  ensurePrivateDir(budgeroHome());
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  ensurePrivateDir(dir);
  const config: WorkerConfig = {
    url: apiUrl,
    auth: 'accessKey',
    spaceId: bundle.spaceId,
    budgetId: bundle.budgetId,
    readOnly: bundle.rights === 'read',
    allowDestructive: bundle.rights === 'write' && bundle.allowDestructive,
    port: 0,
  };
  const meta: ProfileMeta = {
    apiUrl,
    spaceId: bundle.spaceId,
    spaceName: bundle.spaceName,
    budgetId: bundle.budgetId,
    budgetName: bundle.budgetName,
    keyName: bundle.keyName,
    accessKeyId,
    rights: bundle.rights,
    allowDestructive: config.allowDestructive,
    connectedAt: new Date().toISOString(),
  };
  writePrivateFile(join(dir, FILES.config), `${JSON.stringify(config, null, 2)}\n`);
  writePrivateFile(join(dir, FILES.accessKey), `${bundle.accessKey}\n`);
  writePrivateFile(join(dir, FILES.spaceKey), `${bundle.spaceKey}\n`);
  writePrivateFile(join(dir, FILES.meta), `${JSON.stringify(meta, null, 2)}\n`);
  writeRunToken(dir);
  return { dir, meta };
}

/** A new random admin token for this run of the worker (`name:role:token`, the headless `tokens` format). */
export function writeRunToken(dir: string): string {
  const token = randomBytes(32).toString('base64url');
  writePrivateFile(join(dir, FILES.tokens), `cli:admin:${token}\n`);
  return token;
}

export function readRunToken(dir: string): string | undefined {
  const text = readTextOrUndefined(join(dir, FILES.tokens));
  const line = text?.split('\n').find((l) => l.startsWith('cli:'));
  return line?.trim().split(':')[2];
}

export function readMeta(name: string): { dir: string; meta: ProfileMeta } {
  const dir = profileDir(name);
  const meta = readJsonOrUndefined<ProfileMeta>(join(dir, FILES.meta));
  if (!meta || !existsSync(join(dir, FILES.config)))
    throw new CliError(
      name === 'default' ? 'not connected' : `no profile named "${name}"`,
      `run: budgero connect${name === 'default' ? '' : ` --profile ${name}`}`
    );
  return { dir, meta };
}

export function listProfiles(): string[] {
  try {
    return readdirSync(join(budgeroHome(), 'profiles')).filter((n) =>
      existsSync(join(budgeroHome(), 'profiles', n, FILES.meta))
    );
  } catch {
    return [];
  }
}

/**
 * The space can be renamed in the app after pairing: ask the server for its current name (GET
 * /budget-spaces with the key, which answers only the key's space) and keep profile.json in step.
 * Best effort: offline or any error keeps the stored name.
 */
export async function refreshSpaceName(
  dir: string,
  meta: ProfileMeta,
  fetcher: typeof fetch = fetch
): Promise<ProfileMeta> {
  try {
    const key = readTextOrUndefined(join(dir, FILES.accessKey))?.trim();
    if (!key) return meta;
    const res = await fetcher(`${meta.apiUrl}/budget-spaces`, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return meta;
    const body = (await res.json()) as unknown;
    const list = Array.isArray(body)
      ? body
      : ((body as { spaces?: unknown[]; budget_spaces?: unknown[] })?.spaces ??
        (body as { budget_spaces?: unknown[] })?.budget_spaces ??
        []);
    const space = (list as { space_id?: unknown; display_name?: unknown }[]).find(
      (s) => s?.space_id === meta.spaceId
    );
    const name = typeof space?.display_name === 'string' ? space.display_name.trim() : '';
    if (!name || name === meta.spaceName) return meta;
    const next = { ...meta, spaceName: name };
    writePrivateFile(join(dir, FILES.meta), `${JSON.stringify(next, null, 2)}\n`);
    return next;
  } catch {
    return meta;
  }
}
