import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { describe, it, before, after } from 'node:test';
import { AuthError, redactSecrets, requireBudgeroUser, requireCursorApiKey } from './auth.js';

describe('auth', () => {
  const secret = 'test-self-host-jwt-secret-value';
  let previous: string | undefined;

  before(() => {
    previous = process.env.SELF_HOST_JWT_SECRET;
    process.env.SELF_HOST_JWT_SECRET = secret;
  });

  after(() => {
    if (previous === undefined) delete process.env.SELF_HOST_JWT_SECRET;
    else process.env.SELF_HOST_JWT_SECRET = previous;
  });

  it('requires a bearer token', async () => {
    await assert.rejects(() => requireBudgeroUser(null), (err: unknown) => {
      assert.ok(err instanceof AuthError);
      return true;
    });
  });

  it('accepts a valid HS256 self-host JWT', async () => {
    const token = await new SignJWT({ isAdmin: false, tokenVersion: 1 })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('user-123')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(secret));

    const userId = await requireBudgeroUser(`Bearer ${token}`);
    assert.equal(userId, 'user-123');
  });

  it('rejects a forged token', async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('user-123')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('wrong-secret'));

    await assert.rejects(() => requireBudgeroUser(`Bearer ${token}`), AuthError);
  });

  it('requires a Cursor API key', () => {
    assert.throws(() => requireCursorApiKey(null), AuthError);
    assert.equal(requireCursorApiKey('  key-abc  '), 'key-abc');
  });

  it('redacts secrets from log text', () => {
    assert.equal(redactSecrets('using key-abc failed', ['key-abc']), 'using [REDACTED] failed');
  });
});
