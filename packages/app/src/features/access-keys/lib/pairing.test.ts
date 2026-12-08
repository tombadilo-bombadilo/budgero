import { describe, expect, it } from 'vitest';
import vectors from './pairing.vectors.json';
import {
  PAIRING_ALPHABET,
  connectCommand,
  decryptPairingBundle,
  derivePairingKeys,
  encryptPairingBundle,
  formatPairingCode,
  fromBase64,
  generatePairingCode,
  isSpaceKeyBase64,
  normalizePairingCode,
  resolveApiUrl,
  toHex,
  type PairingBundle,
} from './pairing';

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

describe('pairing code', () => {
  it('generates 12 symbols of the Crockford alphabet', () => {
    for (let i = 0; i < 50; i++) {
      const code = generatePairingCode();
      expect(code).toHaveLength(12);
      for (const ch of code) expect(PAIRING_ALPHABET).toContain(ch);
      expect(normalizePairingCode(formatPairingCode(code))).toBe(code);
    }
  });

  it('maps every byte value onto the alphabet by its low 5 bits', () => {
    const code = generatePairingCode((bytes) =>
      bytes.set([0, 31, 32, 255, 1, 2, 3, 4, 5, 6, 7, 8])
    );
    expect(code).toBe('0Z0Z12345678');
  });

  it('formats as XXXX-XXXX-XXXX', () => {
    expect(formatPairingCode('K7QM2XRP9DWA')).toBe('K7QM-2XRP-9DWA');
  });

  it.each(vectors.normalize)('normalises $input', ({ input, output }) => {
    expect(normalizePairingCode(input)).toBe(output);
  });
});

describe('pairing derivation and bundle (fixed vectors)', () => {
  it('derives lookupId and encKey', async () => {
    for (const v of vectors.derivation) {
      const keys = await derivePairingKeys(v.code);
      expect(keys.lookupId).toBe(v.lookupId);
      expect(keys.lookupId).toMatch(/^[0-9a-f]{64}$/);
      expect(toHex(keys.encKey)).toBe(v.encKeyHex);
    }
  });

  it('encrypts the bundle to the fixed ciphertext and back', async () => {
    const { bundle } = vectors;
    const keys = await derivePairingKeys(bundle.code);
    const plain = JSON.parse(bundle.plaintextJson) as PairingBundle;
    const ciphertext = await encryptPairingBundle(keys.encKey, plain, hexToBytes(bundle.nonceHex));
    expect(ciphertext).toBe(bundle.ciphertext);
    expect(await decryptPairingBundle(keys.encKey, bundle.ciphertext)).toEqual(plain);
  });

  it('uses a fresh random nonce by default', async () => {
    const keys = await derivePairingKeys(vectors.bundle.code);
    const plain = JSON.parse(vectors.bundle.plaintextJson) as PairingBundle;
    const a = await encryptPairingBundle(keys.encKey, plain);
    const b = await encryptPairingBundle(keys.encKey, plain);
    expect(a).not.toBe(b);
    expect(fromBase64(a).subarray(0, 12)).not.toEqual(fromBase64(b).subarray(0, 12));
    expect(await decryptPairingBundle(keys.encKey, a)).toEqual(plain);
  });
});

describe('helpers', () => {
  it('accepts only base64 of 32 bytes as a space key', () => {
    const plain = JSON.parse(vectors.bundle.plaintextJson) as PairingBundle;
    expect(isSpaceKeyBase64(plain.spaceKey)).toBe(true);
    expect(isSpaceKeyBase64('AAEC')).toBe(false);
    expect(isSpaceKeyBase64('not base64!')).toBe(false);
  });

  it('resolves the API base to an absolute URL', () => {
    expect(resolveApiUrl('/api/v1', 'https://my.budgero.app')).toBe(
      'https://my.budgero.app/api/v1'
    );
    expect(resolveApiUrl('https://api.example.com/api/v1/', 'http://localhost:4170')).toBe(
      'https://api.example.com/api/v1'
    );
  });

  it('names the server in the connect command unless it is Budgero Cloud', () => {
    expect(connectCommand('https://my.budgero.app/api/v1')).toBe('npx budgero@latest connect');
    expect(connectCommand('https://budget.example.com/api/v1')).toBe(
      'npx budgero@latest connect --server https://budget.example.com/api/v1'
    );
    expect(connectCommand('http://192.168.1.5:3001/api/v1')).toBe(
      'npx budgero@latest connect --server http://192.168.1.5:3001/api/v1'
    );
  });
});
