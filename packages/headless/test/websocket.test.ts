import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { log } from '../src/logging.js';
import {
  buildWebSocketUrl,
  installWebSocketShim,
  ReadOnlyFrameError,
  RefusedFrameError,
  releaseHeldFrames,
  type WebSocketShimOptions,
} from '../src/platform/websocket.js';

vi.mock('../src/logging.js', async (orig) => ({
  ...(await orig<typeof import('../src/logging.js')>()),
  log: vi.fn(),
}));

type Sock = WebSocket & { next(): Promise<string>; closed: Promise<void> };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function opts(over: Partial<WebSocketShimOptions> = {}): WebSocketShimOptions {
  return {
    origin: 'http://localhost:3000',
    onOpen: vi.fn(),
    onUpgradeStatus: vi.fn(),
    onCloseReason: vi.fn(),
    onFrameIn: vi.fn(),
    ...over,
  };
}

/** Writes enabled: mutation frames go to onFrameOut (default: send). */
const writable = (over: Partial<WebSocketShimOptions> = {}) =>
  opts({ readOnly: false, onFrameOut: vi.fn(() => 'send' as const), ...over });

async function wsServer(
  onConn?: (s: import('ws').WebSocket, req: import('node:http').IncomingMessage) => void
) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  wss.on('connection', (s, req) => onConn?.(s, req));
  cleanups.push(async () => {
    wss.clients.forEach((c) => c.terminate());
    await new Promise((r) => wss.close(r));
  });
  return `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`;
}

// Listeners are attached before the socket opens: ws may deliver the first frame in the same tick as the open.
const connect = (url: string) =>
  new Promise<Sock>((resolve, reject) => {
    const s = new (globalThis as any).WebSocket(url) as Sock;
    const buf: string[] = [];
    const waiters: ((m: string) => void)[] = [];
    s.onmessage = (e: any) => (waiters.shift() ?? ((m: string) => buf.push(m)))(e.data);
    s.next = () => new Promise((r) => (buf.length ? r(buf.shift()!) : waiters.push(r)));
    s.closed = new Promise<void>((r) => (s.onclose = () => r()));
    s.onopen = () => resolve(s);
    s.onerror = () => reject(new Error('ws error'));
    cleanups.push(async () => s.close());
  });
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

describe('buildWebSocketUrl', () => {
  it('has the four query params and derives ws from http', () => {
    const u = new URL(buildWebSocketUrl('http://h:3001/api/v1', 'sp1', 'tok', 'cs1'));
    expect(u.protocol).toBe('ws:');
    expect(u.pathname).toBe('/api/v1/ws/sync');
    expect([...u.searchParams.keys()].sort()).toEqual([
      'client_session',
      'protocol',
      'space_id',
      'token',
    ]);
    expect(u.searchParams.get('space_id')).toBe('sp1');
    expect(buildWebSocketUrl('https://h/api/v1', 's', 't', 'c')).toMatch(/^wss:/);
  });
});

describe('upgrade', () => {
  it('Origin header equals origin on upgrade', async () => {
    let origin: string | undefined;
    const url = await wsServer((_s, req) => (origin = req.headers.origin));
    installWebSocketShim(opts());
    await connect(url);
    expect(origin).toBe('http://localhost:3000');
  });

  it.each([426, 404, 403, 401])(
    '%i reaches onUpgradeStatus and the transport sees a close',
    async (status) => {
      const srv: Server = createServer();
      srv.on('upgrade', (_req, sock) => {
        sock.end(`HTTP/1.1 ${status} X\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      });
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
      cleanups.push(() => new Promise((r) => srv.close(() => r())));
      const o = opts();
      installWebSocketShim(o);
      const s = new (globalThis as any).WebSocket(
        `ws://127.0.0.1:${(srv.address() as AddressInfo).port}/`
      ) as Sock;
      const closed = new Promise<void>((r) => (s.onclose = () => r()));
      await closed;
      expect(o.onUpgradeStatus).toHaveBeenCalledWith(status);
      expect(o.onOpen).not.toHaveBeenCalled();
    }
  );
});

describe('close', () => {
  it('onCloseReason receives reason and code (space_reset)', async () => {
    const url = await wsServer((s) => s.close(4001, 'space_reset'));
    const o = opts();
    installWebSocketShim(o);
    const s = await connect(url);
    await s.closed;
    expect(o.onCloseReason).toHaveBeenCalledWith('space_reset', 4001);
  });

  it('held frames dropped on close', async () => {
    const got: string[] = [];
    const url = await wsServer((s) => s.on('message', (d) => got.push(d.toString())));
    installWebSocketShim(writable({ onFrameOut: () => 'hold' }));
    const s = await connect(url);
    s.send(JSON.stringify({ type: 'mutation', mutationId: 'a' }));
    s.close();
    await s.closed;
    vi.mocked(log).mockClear();
    s.send(JSON.stringify({ type: 'mutation', mutationId: 'b' })); // after close: dropped, not held
    expect(log).toHaveBeenCalledWith('debug', 'ws held frame dropped: socket closed');
    releaseHeldFrames();
    await tick();
    expect(got).toEqual([]);
  });
});

describe('mutation sent', () => {
  it('onMutationSent fires after a mutation frame is on the wire, not for catch_up_request', async () => {
    const url = await wsServer();
    const onMutationSent = vi.fn();
    installWebSocketShim(writable({ onMutationSent }));
    const s = await connect(url);
    s.send(JSON.stringify({ type: 'catch_up_request' }));
    expect(onMutationSent).not.toHaveBeenCalled();
    s.send(JSON.stringify({ type: 'mutation', id: 'a' }));
    expect(onMutationSent).toHaveBeenCalledTimes(1);
    s.close();
  });
});

describe('outbound policy', () => {
  it.each(['mutation', 'key_rotation', 'password_changed', 'catch_up_request'])(
    '%s',
    async (type) => {
      const got: string[] = [];
      const url = await wsServer((s) => s.on('message', (d) => got.push(d.toString())));
      installWebSocketShim(opts());
      const s = await connect(url);
      const frame = JSON.stringify({ type });
      if (type === 'catch_up_request') {
        s.send(frame);
        await tick();
        expect(got).toEqual([frame]);
      } else {
        expect(() => s.send(frame)).toThrow(
          type === 'mutation' ? ReadOnlyFrameError : RefusedFrameError
        );
        await tick();
        expect(got).toEqual([]);
      }
    }
  );

  it('readOnly true refuses a mutation even with onFrameOut set', async () => {
    const url = await wsServer();
    const o = writable({ readOnly: true });
    installWebSocketShim(o);
    const s = await connect(url);
    expect(() => s.send(JSON.stringify({ type: 'mutation', id: 'a' }))).toThrow(ReadOnlyFrameError);
    expect(o.onFrameOut).not.toHaveBeenCalled();
  });

  it('writable: onFrameOut refuse throws, send sends; key frames still refused', async () => {
    const got: string[] = [];
    const url = await wsServer((s) => s.on('message', (d) => got.push(d.toString())));
    let verdict: 'send' | 'refuse' = 'refuse';
    installWebSocketShim(writable({ onFrameOut: () => verdict }));
    const s = await connect(url);
    expect(() => s.send(JSON.stringify({ type: 'mutation', mutationId: 'x' }))).toThrow(
      RefusedFrameError
    );
    verdict = 'send';
    s.send(JSON.stringify({ type: 'mutation', mutationId: 'y' }));
    expect(() => s.send(JSON.stringify({ type: 'key_rotation' }))).toThrow(RefusedFrameError);
    await tick();
    expect(got.map((g) => JSON.parse(g).mutationId)).toEqual(['y']);
  });

  it('hold then releaseHeldFrames sends in order and dedups by id', async () => {
    const got: string[] = [];
    const url = await wsServer((s) => s.on('message', (d) => got.push(d.toString())));
    installWebSocketShim(writable({ onFrameOut: () => 'hold' }));
    const s = await connect(url);
    for (const id of ['a', 'b', 'a']) s.send(JSON.stringify({ type: 'mutation', mutationId: id }));
    s.send(JSON.stringify({ type: 'mutation', id: 'c' }));
    await tick();
    expect(got).toEqual([]);
    releaseHeldFrames((f) => f.mutationId !== 'b');
    await tick();
    expect(got.map((g) => JSON.parse(g).mutationId ?? JSON.parse(g).id)).toEqual(['a', 'c']);
    releaseHeldFrames();
    await tick();
    expect(got.map((g) => JSON.parse(g).mutationId ?? JSON.parse(g).id)).toEqual(['a', 'c', 'b']);
  });
});

describe('inbound', () => {
  it('onOpen fires before the first onFrameIn', async () => {
    const order: string[] = [];
    const url = await wsServer((s) => s.send(JSON.stringify({ type: 'sync_state_changed' })));
    installWebSocketShim(
      opts({ onOpen: () => order.push('open'), onFrameIn: () => order.push('in') })
    );
    const s = await connect(url);
    await s.next();
    expect(order).toEqual(['open', 'in']);
  });

  it('onFrameIn throwing still delivers the raw frame to the transport', async () => {
    const raw = JSON.stringify({ type: 'mutation_applied', version: 1 });
    const url = await wsServer((s) => s.send(raw));
    installWebSocketShim(
      opts({
        onFrameIn: () => {
          throw new Error('boom');
        },
      })
    );
    const s = await connect(url);
    expect(await s.next()).toBe(raw);
    expect(log).toHaveBeenCalledWith('error', 'onFrameIn threw', {
      error: 'Error',
      type: 'mutation_applied',
    });
  });

  it('an inbound frame is parsed and passed to onFrameIn', async () => {
    const url = await wsServer((s) =>
      s.send(JSON.stringify({ type: 'mutation_applied', version: 3 }))
    );
    const o = opts();
    installWebSocketShim(o);
    const s = await connect(url);
    await s.next();
    expect(o.onFrameIn).toHaveBeenCalledWith({ type: 'mutation_applied', version: 3 });
  });

  it('a catch-up frame with version < cursor is passed through unchanged (never filters inbound)', async () => {
    const raw = JSON.stringify({
      type: 'catch_up_response',
      mutations: [{ version: 1 }],
      latestVersion: 1,
    });
    const url = await wsServer((s) => s.send(raw));
    installWebSocketShim(opts({ onFrameIn: () => undefined }));
    const s = await connect(url);
    const data = await s.next();
    expect(data).toBe(raw);
  });
});
