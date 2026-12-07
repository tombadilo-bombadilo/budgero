import { createCipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../src/main.js';
import { apiBaseFrom, decryptBundle, deriveFromCode, normalizeCode } from '../src/pairing.js';
import { BUNDLE, memIo, tempHome } from './helpers.js';

// Copied from the app (packages/app/src/features/access-keys/lib/pairing.vectors.json): both sides must agree.
const vectors = JSON.parse(
  readFileSync(new URL('./fixtures/pairing.vectors.json', import.meta.url), 'utf8')
) as {
  derivation: { code: string; formatted: string; lookupId: string; encKeyHex: string }[];
  bundle: { code: string; nonceHex: string; plaintextJson: string; ciphertext: string };
  normalize: { input: string; output: string | null }[];
};

function encrypt(plaintext: string, key: Buffer): string {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return Buffer.concat([nonce, body, c.getAuthTag()]).toString('base64');
}

describe('pairing crypto (contract section 2)', () => {
  it.each(vectors.normalize)('normalises $input', ({ input, output }) => {
    if (output === null) expect(() => normalizeCode(input)).toThrow();
    else expect(normalizeCode(input)).toBe(output);
  });

  it('derives the app vector lookup id and key, from the plain and the formatted code', async () => {
    for (const v of vectors.derivation) {
      for (const code of [v.code, v.formatted]) {
        const { lookupId, encKey } = await deriveFromCode(code);
        expect(lookupId).toBe(v.lookupId);
        expect(encKey.toString('hex')).toBe(v.encKeyHex);
      }
    }
  });

  it("decrypts the app's bundle vector to its plaintext", async () => {
    const { encKey } = await deriveFromCode(vectors.bundle.code);
    const b = decryptBundle(vectors.bundle.ciphertext, encKey);
    expect(b).toEqual(JSON.parse(vectors.bundle.plaintextJson));
    expect(Buffer.from(vectors.bundle.ciphertext, 'base64').subarray(0, 12).toString('hex')).toBe(
      vectors.bundle.nonceHex
    );
  });

  it('refuses a bundle encrypted with another code', async () => {
    const { encKey } = await deriveFromCode('ABCD-EFGH-JKMN');
    expect(() => decryptBundle(vectors.bundle.ciphertext, encKey)).toThrow(/check the code/);
  });

  it('round-trips a bundle made here with node:crypto', async () => {
    const { encKey } = await deriveFromCode('0000-0000-0001');
    const b = decryptBundle(encrypt(JSON.stringify(BUNDLE), encKey), encKey);
    expect(b.accessKey).toBe(BUNDLE.accessKey);
  });

  it('turns --server into an API base', () => {
    expect(apiBaseFrom('https://budget.example.com')).toBe('https://budget.example.com/api/v1');
    expect(apiBaseFrom('https://budget.example.com/api/v1/')).toBe(
      'https://budget.example.com/api/v1'
    );
    expect(apiBaseFrom('http://nas:8080/budgero')).toBe('http://nas:8080/budgero/api/v1');
    expect(() => apiBaseFrom('ftp://x')).toThrow();
  });
});

describe('budgero connect', () => {
  let env: ReturnType<typeof tempHome>;
  beforeEach(() => {
    env = tempHome();
  });
  afterEach(() => env.cleanup());

  function fakeServer(ciphertext: string, lookupId: string, rights: 'read' | 'write' = 'write') {
    const calls: string[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      calls.push(url);
      const auth = new Headers(init?.headers).get('authorization');
      if (url === `https://my.budgero.app/api/v1/access-keys/pairings/${lookupId}`)
        return Response.json({ ciphertext });
      if (url === 'https://my.budgero.app/api/v1/access-keys/self') {
        if (auth !== `Bearer ${JSON.parse(vectors.bundle.plaintextJson).accessKey}`)
          return new Response('{}', { status: 401 });
        return Response.json({
          accessKey: {
            id: 'ak-1',
            name: 'Laptop',
            spaceId: '7b0c7a52-2f4e-4d7b-9a51-3f3c1a1b2c3d',
            rights,
            allowDestructive: false,
          },
          userId: 'u1',
        });
      }
      return new Response('{}', { status: 404 });
    };
    return { calls, fetcher };
  }

  it('pairs with the app vector and writes a private headless profile', async () => {
    const { lookupId } = await deriveFromCode(vectors.bundle.code);
    const { calls, fetcher } = fakeServer(vectors.bundle.ciphertext, lookupId);
    const io = memIo();
    const code = await run(['connect', '--code', 'k7qm-2xrp-9dwa'], io, { fetcher });
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(calls).toHaveLength(2);
    expect(io.stdout[0]).toContain('Connected to "Household" (my.budgero.app).');
    expect(io.stdout[1]).toMatch(
      /^Default budget: "Household budget"\. The space's other budgets work too/
    );

    const dir = join(env.home, 'profiles', 'default');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const f of ['config.json', 'access.key', 'space.key', 'tokens', 'profile.json'])
      expect(statSync(join(dir, f)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))).toEqual({
      url: 'https://my.budgero.app/api/v1',
      auth: 'accessKey',
      spaceId: '7b0c7a52-2f4e-4d7b-9a51-3f3c1a1b2c3d',
      budgetId: 1,
      readOnly: false,
      allowDestructive: false,
      port: 0,
    });
    const plain = JSON.parse(vectors.bundle.plaintextJson);
    expect(readFileSync(join(dir, 'access.key'), 'utf8')).toBe(`${plain.accessKey}\n`);
    expect(readFileSync(join(dir, 'space.key'), 'utf8')).toBe(`${plain.spaceKey}\n`);
    expect(readFileSync(join(dir, 'tokens'), 'utf8')).toMatch(/^cli:admin:[A-Za-z0-9_-]{43}\n$/);
    expect(readdirSync(dir).some((f) => f.includes('.tmp'))).toBe(false);
  });

  it('takes the rights the server reports for the key over the bundle', async () => {
    const { lookupId } = await deriveFromCode(vectors.bundle.code);
    const { fetcher } = fakeServer(vectors.bundle.ciphertext, lookupId, 'read');
    expect(
      await run(['connect', '--code', vectors.bundle.code, '--json'], memIo(), { fetcher })
    ).toBe(0);
    const config = JSON.parse(
      readFileSync(join(env.home, 'profiles', 'default', 'config.json'), 'utf8')
    );
    expect(config.readOnly).toBe(true);
  });

  it('explains an expired or used code and writes nothing', async () => {
    const io = memIo();
    const fetcher = async () => new Response('{}', { status: 404 });
    expect(await run(['connect', '--code', 'K7QM-2XRP-9DWA', '-p', 'work'], io, { fetcher })).toBe(
      1
    );
    expect(io.stderr.join('\n')).toMatch(/no pairing found.*\n.*expire after 10 minutes/);
    expect(existsSync(join(env.home, 'profiles', 'work'))).toBe(false);
  });

  it('rejects a malformed code before any request', async () => {
    const io = memIo();
    let called = false;
    const fetcher = async () => {
      called = true;
      return new Response('{}');
    };
    expect(await run(['connect', '--code', 'K7QM-2XRP-9DWU'], io, { fetcher })).toBe(2);
    expect(called).toBe(false);
  });
});
