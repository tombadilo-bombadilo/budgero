import { createHmac, timingSafeEqual } from 'node:crypto';
import { jwtVerify } from 'jose';

export class AuthError extends Error {
  status = 401;
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

function getJwtSecret(): Uint8Array {
  const secret = process.env.SELF_HOST_JWT_SECRET?.trim();
  if (!secret) {
    throw new AuthError('SELF_HOST_JWT_SECRET is not configured');
  }
  return new TextEncoder().encode(secret);
}

/** Validate a Budgero self-host bearer JWT. Returns the subject (user id). */
export async function requireBudgeroUser(authorizationHeader: string | null): Promise<string> {
  if (!authorizationHeader?.startsWith('Bearer ')) {
    throw new AuthError('Missing Authorization bearer token');
  }
  const token = authorizationHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new AuthError('Missing Authorization bearer token');
  }

  try {
    const { payload } = await jwtVerify(token, getJwtSecret(), {
      algorithms: ['HS256'],
    });
    const subject = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!subject) {
      throw new AuthError('Invalid token subject');
    }
    return subject;
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError('Invalid or expired token');
  }
}

export function requireCursorApiKey(headerValue: string | null, bodyValue?: string): string {
  const key = (headerValue ?? bodyValue ?? '').trim();
  if (!key) {
    throw new AuthError('Missing Cursor API key');
  }
  return key;
}

/** Redact secrets from log-facing strings. */
export function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function hmacSessionId(userId: string, conversationId: string): string {
  const secret = process.env.SELF_HOST_JWT_SECRET?.trim() || 'cursor-bridge';
  return createHmac('sha256', secret).update(`${userId}:${conversationId}`).digest('hex').slice(0, 24);
}
