import type { IncomingMessage } from 'node:http';
import { SchemaError } from '../writes/schemas.js';

/** The JSON object body; stops reading past `limit` (the server discards the rest). */
export async function readJsonBody(req: IncomingMessage, limit = 65_536): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new SchemaError('body', 'body too large');
    chunks.push(c as Buffer);
  }
  let v: unknown;
  try {
    v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new SchemaError('body', 'invalid JSON');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    throw new SchemaError('body', 'body must be a JSON object');
  return v;
}

/** `Idempotency-Key` is required on writes. */
export function idempotencyKey(req: IncomingMessage): string {
  const k = req.headers['idempotency-key'];
  // pushq_ is the push drain's key space: a REST key there would turn a pending push into key_reuse
  if (typeof k !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(k) || k.startsWith('pushq_'))
    throw new SchemaError('Idempotency-Key');
  return k;
}
