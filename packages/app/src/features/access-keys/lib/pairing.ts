/**
 * Pairing code and bundle for "Connect a device" (CLI / MCP).
 *
 * The app creates an access key, then encrypts a bundle (access key, space key,
 * space and budget ids) with a key derived from a short one-time code. The server
 * only stores the ciphertext under `lookupId`; the code itself never leaves the
 * browser. The CLI derives the same values from the code the user types.
 *
 * Contract: PBKDF2-HMAC-SHA256(code, "budgero-pair-v1", 600000) -> 64 bytes;
 * lookupId = hex(bytes 0..31), encKey = bytes 32..63 (AES-256-GCM).
 * ciphertext = base64(nonce(12) || AES-GCM(encKey, nonce, plaintext) incl. tag).
 */

export const PAIRING_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const PAIRING_CODE_LENGTH = 12;
export const PAIRING_SALT = 'budgero-pair-v1';
export const PAIRING_ITERATIONS = 600_000;
export const PAIRING_TTL_MS = 10 * 60 * 1000;
const NONCE_BYTES = 12;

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

export interface PairingKeys {
  lookupId: string;
  encKey: Uint8Array;
}

/** 12 Crockford base32 symbols (60 random bits), normalised form without dashes. */
export function generatePairingCode(random: (bytes: Uint8Array) => void = fillRandom): string {
  const bytes = new Uint8Array(PAIRING_CODE_LENGTH);
  random(bytes);
  // 256 is a multiple of 32, so the low 5 bits of each byte are uniform.
  let code = '';
  for (const byte of bytes) code += PAIRING_ALPHABET[byte & 31];
  return code;
}

/** `XXXXXXXXXXXX` -> `XXXX-XXXX-XXXX`. */
export function formatPairingCode(code: string): string {
  return [code.slice(0, 4), code.slice(4, 8), code.slice(8, 12)].join('-');
}

/**
 * Uppercase, drop dashes and whitespace, map O->0, I->1, L->1.
 * Returns null when the result is not 12 symbols of the alphabet.
 */
export function normalizePairingCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[-\s]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (code.length !== PAIRING_CODE_LENGTH) return null;
  for (const ch of code) if (!PAIRING_ALPHABET.includes(ch)) return null;
  return code;
}

/** Derives `lookupId` (64 lowercase hex chars) and the AES key from a normalised code. */
export async function derivePairingKeys(code: string): Promise<PairingKeys> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: enc.encode(PAIRING_SALT),
        iterations: PAIRING_ITERATIONS,
      },
      baseKey,
      64 * 8
    )
  );
  return { lookupId: toHex(bits.subarray(0, 32)), encKey: bits.slice(32, 64) };
}

/** base64(nonce || AES-256-GCM(encKey, nonce, utf8(JSON(bundle))) incl. tag). */
export async function encryptPairingBundle(
  encKey: Uint8Array,
  bundle: PairingBundle,
  nonce: Uint8Array = randomBytes(NONCE_BYTES)
): Promise<string> {
  if (nonce.length !== NONCE_BYTES) throw new Error('pairing nonce must be 12 bytes');
  const key = await crypto.subtle.importKey('raw', toArrayBuffer(encKey), 'AES-GCM', false, [
    'encrypt',
  ]);
  const plaintext = new TextEncoder().encode(JSON.stringify(bundle));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(nonce) }, key, plaintext)
  );
  const out = new Uint8Array(NONCE_BYTES + sealed.length);
  out.set(nonce, 0);
  out.set(sealed, NONCE_BYTES);
  return toBase64(out);
}

/** Inverse of encryptPairingBundle (used by tests; the CLI has its own). */
export async function decryptPairingBundle(
  encKey: Uint8Array,
  ciphertext: string
): Promise<PairingBundle> {
  const raw = fromBase64(ciphertext);
  const key = await crypto.subtle.importKey('raw', toArrayBuffer(encKey), 'AES-GCM', false, [
    'decrypt',
  ]);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(raw.subarray(0, NONCE_BYTES)) },
    key,
    toArrayBuffer(raw.subarray(NONCE_BYTES))
  );
  return JSON.parse(new TextDecoder().decode(plain)) as PairingBundle;
}

/** True when `value` is standard base64 of exactly 32 bytes (the headless `space.key` format). */
export function isSpaceKeyBase64(value: string): boolean {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return false;
  try {
    return fromBase64(value).length === 32;
  } catch {
    return false;
  }
}

/** Absolute API base the app uses, e.g. `https://my.budgero.app/api/v1` (no trailing slash). */
export function resolveApiUrl(base: string, origin: string): string {
  return new URL(base, origin).href.replace(/\/+$/, '');
}

/** The API base the `budgero` CLI uses when `connect` gets no `--server`. */
export const CLOUD_API_URL = 'https://my.budgero.app/api/v1';

/**
 * The command a device runs to redeem a code. The code alone does not say which server holds the pairing,
 * so any server other than Budgero Cloud is named with `--server` (the same apiUrl the bundle carries).
 */
export function connectCommand(apiUrl: string): string {
  const base = 'npx budgero@latest connect';
  return apiUrl.replace(/\/+$/, '') === CLOUD_API_URL ? base : `${base} --server ${apiUrl}`;
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function fromBase64(value: string): Uint8Array {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function fillRandom(bytes: Uint8Array): void {
  crypto.getRandomValues(bytes);
}

function randomBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return bytes;
}
