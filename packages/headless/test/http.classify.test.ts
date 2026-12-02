import { afterEach, describe, expect, it } from 'vitest';
import {
  AuthFailure,
  BadResponse,
  HeadlessHttp,
  ServerFailure,
  TransportFailure,
  classifyFailure,
  installFetchBaseUrl,
  throwingUploadBlob,
} from '../src/platform/http.js';

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
function make(handler: Handler, token: string | null = 't0k') {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (u: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(u), init });
    return handler(String(u), init);
  }) as typeof fetch;
  const http = new HeadlessHttp({
    baseUrl: 'https://h/api/v1',
    origin: 'https://app.h',
    getToken: () => token,
    fetch: fetchFn,
  });
  return { http, calls };
}
const blob = (v?: string) =>
  new Response(new Uint8Array([1, 2]), {
    status: 200,
    headers: v === undefined ? {} : { 'X-Mutation-Version': v },
  });

describe('failure classification', () => {
  it('a 200 with an HTML body (the SPA, wrong base url) is BadResponse, classified server, never transport', async () => {
    const html = () =>
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    for (const call of [
      (h: HeadlessHttp) => h.versionLatest(),
      (h: HeadlessHttp) => h.login('u', 'p'),
      (h: HeadlessHttp) => h.listSpaces(),
    ]) {
      const { http } = make(html);
      const e = await call(http).catch((x) => x);
      expect(e).toBeInstanceOf(BadResponse);
      expect(classifyFailure(e)).toBe('server');
    }
  });
  it('ECONNREFUSED is transport', async () => {
    const { http } = make(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    });
    const e = await http.listSpaces().catch((x) => x);
    expect(e).toBeInstanceOf(TransportFailure);
    expect(classifyFailure(e)).toBe('transport');
  });
  it('503 is transport', async () => {
    const { http } = make(() => new Response('x', { status: 503 }));
    expect(classifyFailure(await http.listSpaces().catch((x) => x))).toBe('transport');
  });
  it('429 (the server login limiter: ~10 per IP, then 1 per 10 s) is transport: retried, never auth_failed', async () => {
    const { http } = make(
      () => new Response('{"message":"too many attempts, please try again later"}', { status: 429 })
    );
    const e = await http.login('u', 'p').catch((x) => x);
    expect(e).toBeInstanceOf(TransportFailure);
    expect(classifyFailure(e)).toBe('transport');
  });
  it('422 with body is server', async () => {
    const { http } = make(() => new Response('bad input', { status: 422 }));
    const e = await http.listSpaces().catch((x) => x);
    expect(e).toBeInstanceOf(ServerFailure);
    expect(e.status).toBe(422);
    expect(e.body).toBe('bad input');
    expect(classifyFailure(e)).toBe('server');
  });
  it('401 is AuthFailure', async () => {
    const { http } = make(() => new Response('', { status: 401 }));
    const e = await http.listSpaces().catch((x) => x);
    expect(e).toBeInstanceOf(AuthFailure);
    expect(classifyFailure(e)).toBe('auth');
  });
  it('classification walks .cause', () => {
    expect(classifyFailure(new Error('w', { cause: new AuthFailure() }))).toBe('auth');
    expect(classifyFailure(new Error('w', { cause: new ServerFailure(400, '') }))).toBe('server');
    expect(classifyFailure(new Error('w', { cause: new TransportFailure('x') }))).toBe('transport');
  });
  it('404 is null for blob/state/profile, ServerFailure for listSpaces/versionLatest', async () => {
    const { http } = make(() => new Response('', { status: 404 }));
    expect(await http.downloadBlob('s')).toBeNull();
    expect(await http.getDatabaseState('s')).toBeNull();
    expect(await http.getProfile()).toBeNull();
    await expect(http.listSpaces()).rejects.toBeInstanceOf(ServerFailure);
    await expect(http.versionLatest()).rejects.toBeInstanceOf(ServerFailure);
  });
  it('timeout/abort is transport', () => {
    expect(classifyFailure(new DOMException('t', 'TimeoutError'))).toBe('transport');
    expect(classifyFailure(new DOMException('t', 'AbortError'))).toBe('transport');
  });
});

describe('bound recording', () => {
  it('header 0 is present with value 0', async () => {
    const { http } = make(() => blob('0'));
    await http.downloadBlob('s');
    expect(http.lastBlobBound()).toEqual({ present: true, value: 0 });
  });
  it('no header is absent', async () => {
    const { http } = make(() => blob());
    await http.downloadBlob('s');
    expect(http.lastBlobBound()).toEqual({ present: false });
  });
  it('last of two blob responses wins', async () => {
    const seq = ['5', '9'];
    const { http } = make(() => blob(seq.shift()));
    await http.downloadBlob('s');
    await http.downloadBlob('s');
    expect(http.lastBlobBound()).toEqual({ present: true, value: 9 });
  });
  it('getDatabaseState body is recorded', async () => {
    const { http } = make(() => Response.json({ version: 3, mutation_version: 7 }));
    expect(http.lastDatabaseState()).toBeUndefined();
    await http.getDatabaseState('s');
    expect(http.lastDatabaseState()).toEqual({ version: 3, mutation_version: 7 });
  });
  it('a 404 after a 200 resets the recorded state and bound (no stale body)', async () => {
    const seq: Response[] = [
      Response.json({ version: 3, mutation_version: 7 }),
      new Response('', { status: 404 }),
      blob('9'),
      new Response('', { status: 404 }),
    ];
    const { http } = make(() => seq.shift()!);
    await http.getDatabaseState('s');
    expect(await http.getDatabaseState('s')).toBeNull();
    expect(http.lastDatabaseState()).toBeUndefined();
    await http.downloadBlob('s');
    expect(await http.downloadBlob('s')).toBeNull();
    expect(http.lastBlobBound()).toEqual({ present: false });
  });
});

describe('requests', () => {
  it('sends Origin and Bearer; omits Bearer without token', async () => {
    const a = make(() => Response.json([]));
    await a.http.listSpaces();
    const h = new Headers(a.calls[0].init.headers);
    expect(h.get('Origin')).toBe('https://app.h');
    expect(h.get('Authorization')).toBe('Bearer t0k');
    expect(a.calls[0].url).toBe('https://h/api/v1/budget-spaces');
    const b = make(() => Response.json([]), null);
    await b.http.listSpaces();
    expect(new Headers(b.calls[0].init.headers).has('Authorization')).toBe(false);
  });
  it('login posts username/password and derives expiry from the JWT exp', async () => {
    const payload = Buffer.from(JSON.stringify({ exp: 2000 })).toString('base64url');
    const { http, calls } = make(() => Response.json({ token: `a.${payload}.c` }));
    const r = await http.login('u', 'p');
    expect(r.expiresAt).toBe(2_000_000);
    expect(calls[0].url).toBe('https://h/api/v1/auth/local/login');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ username: 'u', password: 'p' });
  });
  it('health is HEAD /health', async () => {
    const { http, calls } = make(() => new Response(null, { status: 200 }));
    expect(await http.checkApiHealth()).toBe(true);
    expect(calls[0].init.method).toBe('HEAD');
  });
  it('throwingUploadBlob throws', async () => {
    await expect((throwingUploadBlob as () => Promise<unknown>)()).rejects.toThrow(
      'headless never uploads'
    );
  });
});

describe('installFetchBaseUrl', () => {
  const orig = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = orig;
  });
  it('resolves /api/ paths and leaves absolute URLs alone', async () => {
    const seen: string[] = [];
    globalThis.fetch = (async (u: string | URL) => {
      seen.push(String(u));
      return new Response('');
    }) as typeof fetch;
    installFetchBaseUrl('https://h/api/v1');
    await fetch('/api/v1/fx?x=1');
    await fetch('https://other/x');
    expect(seen).toEqual(['https://h/api/v1/fx?x=1', 'https://other/x']);
  });
});
