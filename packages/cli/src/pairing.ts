// Pairing code → bundle (contract section 2). The app encrypts a bundle (access key, space key, ids)
// with a key derived from a one-time code and uploads only the ciphertext, filed under a lookup id
// derived from the same code. The code itself never reaches the server.

import { createDecipheriv, pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';
import { CliError, UsageError } from './paths.js';

const pbkdf2Async = promisify(pbkdf2);

export const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 12;
export const PAIR_SALT = 'budgero-pair-v1';
export const PAIR_ITERATIONS = 600_000;

export interface PairingBundle {
  v: 1;
  apiUrl: string;
  spaceId: string;
  spaceName: string;
  budgetId: number;
  budgetName: string;
  accessKey: string;
  spaceKey: string;
  rights: 'read' | 'write';
  allowDestructive: boolean;
  keyName: string;
}

/** Uppercase, drop `-` and spaces, O→0, I/L→1; then exactly 12 Crockford symbols. */
export function normalizeCode(input: string): string {
  const s = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== CODE_LENGTH || [...s].some((c) => !CROCKFORD.includes(c)))
    throw new UsageError('that is not a pairing code (12 letters and digits, like K7QM-2XRP-9DWA)');
  return s;
}

/** PBKDF2-HMAC-SHA256(code, "budgero-pair-v1", 600000) → 64 bytes: lookup id (hex of 0..31) + AES key (32..63). */
export async function deriveFromCode(code: string): Promise<{ lookupId: string; encKey: Buffer }> {
  const out = await pbkdf2Async(
    Buffer.from(normalizeCode(code), 'utf8'),
    Buffer.from(PAIR_SALT, 'utf8'),
    PAIR_ITERATIONS,
    64,
    'sha256'
  );
  return {
    lookupId: out.subarray(0, 32).toString('hex'),
    encKey: Buffer.from(out.subarray(32, 64)),
  };
}

/** base64( nonce(12) ‖ AES-256-GCM ciphertext ‖ tag(16) ), no AAD. */
export function decryptBundle(ciphertextB64: string, encKey: Buffer): PairingBundle {
  const raw = Buffer.from(ciphertextB64, 'base64');
  if (raw.length < 12 + 16 + 2) throw new CliError('the pairing bundle is damaged');
  const nonce = raw.subarray(0, 12);
  const tag = raw.subarray(raw.length - 16);
  const body = raw.subarray(12, raw.length - 16);
  let plain: Buffer;
  try {
    const d = createDecipheriv('aes-256-gcm', encKey, nonce);
    d.setAuthTag(tag);
    plain = Buffer.concat([d.update(body), d.final()]);
  } catch {
    throw new CliError('could not decrypt the pairing bundle: check the code');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain.toString('utf8'));
  } catch {
    throw new CliError('the pairing bundle is not valid JSON');
  }
  return checkBundle(parsed);
}

export function checkBundle(b: unknown): PairingBundle {
  const o = (b ?? {}) as Record<string, unknown>;
  const bad = (field: string) => new CliError(`the pairing bundle has an invalid ${field}`);
  if (o.v !== 1) throw new CliError('this pairing code is from a newer Budgero: update budgero');
  if (typeof o.apiUrl !== 'string' || !/^https?:\/\//.test(o.apiUrl)) throw bad('apiUrl');
  for (const k of ['spaceId', 'spaceName', 'budgetName', 'keyName'] as const)
    if (typeof o[k] !== 'string') throw bad(k);
  if (!Number.isSafeInteger(o.budgetId) || (o.budgetId as number) < 1) throw bad('budgetId');
  if (typeof o.accessKey !== 'string' || !/^bgk_[A-Za-z0-9_-]{43,}$/.test(o.accessKey))
    throw bad('accessKey');
  if (typeof o.spaceKey !== 'string' || Buffer.from(o.spaceKey, 'base64').length !== 32)
    throw bad('spaceKey');
  if (o.rights !== 'read' && o.rights !== 'write') throw bad('rights');
  if (typeof o.allowDestructive !== 'boolean') throw bad('allowDestructive');
  return o as unknown as PairingBundle;
}

/** The server that holds the pairing: the code alone does not say, so cloud unless `--server` says otherwise. */
export const DEFAULT_SERVER = 'https://my.budgero.app/api/v1';

/** Normalises `--server`: an origin (`https://budget.example.com`) gets `/api/v1`; a full API base stays. */
export function apiBaseFrom(server: string): string {
  let u: URL;
  try {
    u = new URL(server);
  } catch {
    throw new UsageError(`invalid server URL: ${server}`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    throw new UsageError(`invalid server URL: ${server}`);
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.origin}${path.endsWith('/api/v1') ? path : `${path}/api/v1`}`;
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** GET /access-keys/pairings/:lookupId (single use). */
export async function fetchPairing(
  apiBase: string,
  lookupId: string,
  fetcher: Fetcher = fetch
): Promise<string> {
  let res: Response;
  try {
    res = await fetcher(`${apiBase}/access-keys/pairings/${lookupId}`, {
      headers: { accept: 'application/json' },
    });
  } catch {
    throw new CliError(
      `cannot reach ${new URL(apiBase).origin}`,
      'check your connection or --server'
    );
  }
  if (res.status === 404)
    throw new CliError(
      'no pairing found for this code',
      'codes work once and expire after 10 minutes: make a new one in Budgero (Settings → Access keys)'
    );
  if (res.status === 429) throw new CliError('too many tries: wait a minute and try again');
  if (!res.ok) throw new CliError(`the server answered ${res.status} for the pairing`);
  const body = (await res.json().catch(() => ({}))) as { ciphertext?: unknown };
  if (typeof body.ciphertext !== 'string') throw new CliError('the server sent no pairing bundle');
  return body.ciphertext;
}

export interface AccessKeySelf {
  accessKey: {
    id: string;
    name: string;
    spaceId: string;
    rights: 'read' | 'write';
    allowDestructive: boolean;
    revokedAt?: string | null;
  };
  userId?: string;
}

/** GET /access-keys/self with the key as bearer: proves the key works before anything is written. */
export async function checkAccessKey(
  apiBase: string,
  accessKey: string,
  fetcher: Fetcher = fetch
): Promise<AccessKeySelf> {
  let res: Response;
  try {
    res = await fetcher(`${apiBase}/access-keys/self`, {
      headers: { authorization: `Bearer ${accessKey}`, accept: 'application/json' },
    });
  } catch {
    throw new CliError(`cannot reach ${new URL(apiBase).origin}`);
  }
  if (res.status === 401) throw new CliError('the server refused the access key (revoked?)');
  if (!res.ok) throw new CliError(`the server answered ${res.status} when checking the access key`);
  const body = (await res.json().catch(() => undefined)) as AccessKeySelf | undefined;
  if (!body?.accessKey || typeof body.accessKey.id !== 'string')
    throw new CliError('unexpected answer when checking the access key');
  return body;
}
