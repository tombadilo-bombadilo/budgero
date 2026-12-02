import { describe, it, expect, vi, afterEach } from 'vitest';
import { log, redact, setLogState } from '../src/logging.js';

afterEach(() => {
  vi.restoreAllMocks();
  setLogState('starting');
});

function capture(): string[] {
  const out: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => {
    out.push(s);
    return true;
  }) as never);
  return out;
}

describe('redact', () => {
  it('hides token and encryptedPayload, keeps mutationId, recurses and scrubs Bearer', () => {
    const r = redact({
      token: 'abc',
      encryptedPayload: 'zzz',
      mutationId: 'm1',
      nested: { Password: 'p', list: [{ args: [1], ok: 1 }], header: 'Bearer abc.def-1 trailing' },
    }) as any;
    expect(r.token).toBe('[redacted]');
    expect(r.encryptedPayload).toBe('[redacted]');
    expect(r.mutationId).toBe('m1');
    expect(r.nested.Password).toBe('[redacted]');
    expect(r.nested.list[0]).toEqual({ args: '[redacted]', ok: 1 });
    expect(r.nested.header).toBe('Bearer [redacted] trailing');
  });
});

describe('redact suffix match', () => {
  it('redacts any field ending in a secret word, keeps ids', () => {
    const r = redact({
      accessToken: 'a',
      apiKey: 'b',
      spaceKey: 'c',
      refresh_token: 'd',
      Cookie: 'e',
      'x-api-key': 'f',
      mutationId: 'm',
      opId: 'o',
      version: 3,
      headers: { authorization: 'Basic zzz' },
    }) as any;
    for (const k of ['accessToken', 'apiKey', 'spaceKey', 'refresh_token', 'Cookie', 'x-api-key'])
      expect(r[k]).toBe('[redacted]');
    expect(r.headers.authorization).toBe('[redacted]');
    expect([r.mutationId, r.opId, r.version]).toEqual(['m', 'o', 3]);
  });

  it('redacts plural forms too', () => {
    const r = redact({
      tokens: ['a'],
      passwords: 'p',
      secrets: { x: 1 },
      apiKeys: ['k'],
      cookies: 'c',
      record: 'r',
    }) as any;
    for (const k of ['tokens', 'passwords', 'secrets', 'apiKeys', 'cookies'])
      expect(r[k]).toBe('[redacted]');
    expect(r.record).toBe('r');
  });
});

describe('log', () => {
  it('writes one JSON line with state, passes mutationId, redacts fields', () => {
    const out = capture();
    log('info', 'hello', { mutationId: 'm9', token: 'secret' });
    setLogState('ready');
    log('warn', 'again');
    expect(out).toHaveLength(2);
    const a = JSON.parse(out[0]);
    expect(a).toMatchObject({
      level: 'info',
      msg: 'hello',
      state: 'starting',
      mutationId: 'm9',
      token: '[redacted]',
    });
    expect(new Date(a.ts).toISOString()).toBe(a.ts);
    expect(out[0].endsWith('\n')).toBe(true);
    expect(JSON.parse(out[1]).state).toBe('ready');
  });

  it('scrubs Bearer in msg (case-insensitive)', () => {
    const out = capture();
    log('error', 'fetch failed: Authorization: bearer abc123');
    expect(JSON.parse(out[0]).msg).toBe('fetch failed: Authorization: Bearer [redacted]');
  });

  it('caller fields cannot overwrite core fields', () => {
    const out = capture();
    setLogState('ready');
    log('info', 'x', { state: 'forged', level: 'error', msg: 'bad', ts: 'no' });
    const l = JSON.parse(out[0]);
    expect(l).toMatchObject({ state: 'ready', level: 'info', msg: 'x' });
    expect(l.ts).not.toBe('no');
  });
});

describe('redact special values', () => {
  it('handles Error, Date and circular references', () => {
    const c: any = { a: 1 };
    c.self = c;
    const r = redact({ e: new Error('Bearer xyz boom'), d: new Date(0), c }) as any;
    expect(r.e).toEqual({ name: 'Error', message: 'Bearer [redacted] boom' });
    expect(r.d).toBe('1970-01-01T00:00:00.000Z');
    expect(r.c.self).toBe('[circular]');
  });

  it('keeps shared non-circular references', () => {
    const o = { x: 1 };
    expect(redact({ a: o, b: o, c: [o, o] })).toEqual({
      a: { x: 1 },
      b: { x: 1 },
      c: [{ x: 1 }, { x: 1 }],
    });
  });
});
