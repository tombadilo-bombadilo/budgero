import { createHash, randomBytes } from 'node:crypto';

const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');

/** Sorted keys, no whitespace. Arrays keep order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x ?? null)).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const parts = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`);
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export const bodyHash = (method: string, path: string, body: unknown): string =>
  sha256hex(`${method} ${path} ${canonicalJson(body)}`);

export const newNonce = (): string => randomBytes(32).toString('hex');

/** `i` is the 1-based position in the record. */
export const opIdFor = (nonce: string, i: number): string => `hdl_${sha256hex(`${nonce}#${i}`)}`;

/** Non-reversible log reference for an Idempotency-Key: the key itself never reaches the log. */
export const keyRef = (key: string): string => sha256hex(key).slice(0, 12);
