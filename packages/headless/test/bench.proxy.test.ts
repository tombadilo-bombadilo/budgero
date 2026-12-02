import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WS, { WebSocketServer } from 'ws';
import { Proxy } from '../bench/proxy.js';

// Target: HTTP echo with an X-Mutation-Version header + a WS server that greets and echoes.
let target: Server;
let wss: WebSocketServer;
let targetUrl: string;
const serverGot: unknown[] = [];
const serverClosed: { code: number; reason: string }[] = [];

beforeAll(async () => {
  target = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json', 'x-mutation-version': '5' });
    res.end(JSON.stringify({ path: req.url }));
  });
  wss = new WebSocketServer({ server: target });
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'hello' }));
    ws.on('close', (code, reason) => serverClosed.push({ code, reason: reason.toString() }));
    ws.on('message', (d, binary) => {
      if (binary) return void ws.send(d); // binary echo
      const f = JSON.parse(d.toString());
      if (f.type === 'close_me') return void ws.close(4001, 'space_reset');
      serverGot.push(f);
      ws.send(JSON.stringify({ type: 'echo', of: f.type }));
    });
  });
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
  targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
});
afterAll(async () => {
  wss.close();
  await new Promise((r) => target.close(r));
});

let proxy: Proxy | undefined;
afterEach(async () => {
  await proxy?.stop();
  proxy = undefined;
  serverGot.length = 0;
  serverClosed.length = 0;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wsUrl = (p: Proxy) => `${p.url.replace(/^http/, 'ws')}/ws/sync?token=t`;

/** Opens a client through the proxy; collects inbound frames. */
async function client(p: Proxy): Promise<{ ws: WS; got: { type: string; of?: string }[] }> {
  const ws = new WS(wsUrl(p), { headers: { Origin: 'http://bench.local' } });
  const got: { type: string; of?: string }[] = [];
  ws.on('message', (d) => got.push(JSON.parse(d.toString())));
  await new Promise((r, j) => {
    ws.once('open', r);
    ws.once('error', j);
  });
  return { ws, got };
}

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await sleep(10);
  }
}

describe('bench Proxy', () => {
  it('HTTP pass-through records method, path (no query) and status', async () => {
    proxy = await Proxy.start(targetUrl);
    expect(proxy.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/);
    const res = await fetch(`${proxy.url}/database/state?space_id=s`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: '/api/v1/database/state?space_id=s' });
    await fetch(`${proxy.url}/health`, { method: 'HEAD' });
    expect(proxy.log.map(({ method, path, status }) => ({ method, path, status }))).toEqual([
      { method: 'GET', path: '/api/v1/database/state', status: 200 },
      { method: 'HEAD', path: '/api/v1/health', status: 200 },
    ]);
    expect(typeof proxy.log[0]!.at).toBe('number');
  });

  it('WS frames pass both ways and the upgrade is counted and logged', async () => {
    proxy = await Proxy.start(targetUrl);
    const { ws, got } = await client(proxy);
    ws.send(JSON.stringify({ type: 'catch_up_request' }));
    await until(() => got.some((f) => f.type === 'echo'));
    expect(got.map((f) => f.type)).toEqual(['hello', 'echo']);
    expect(serverGot).toEqual([{ type: 'catch_up_request' }]);
    expect(proxy.wsUpgrades).toBe(1);
    expect(proxy.log).toContainEqual(
      expect.objectContaining({ method: 'GET', path: '/api/v1/ws/sync', status: 101 })
    );
    ws.close();
  });

  it('holdFrames holds a mutation frame until release(), in order', async () => {
    proxy = await Proxy.start(targetUrl);
    const dirs: string[] = [];
    proxy.holdFrames((f, dir) => {
      dirs.push(dir);
      return (f as { type: string }).type === 'mutation';
    });
    const { ws, got } = await client(proxy);
    ws.send(JSON.stringify({ type: 'mutation', n: 1 }));
    ws.send(JSON.stringify({ type: 'mutation', n: 2 }));
    ws.send(JSON.stringify({ type: 'catch_up_request' }));
    await until(() => serverGot.length === 1);
    await sleep(100);
    expect(serverGot).toEqual([{ type: 'catch_up_request' }]);
    expect(dirs).toContain('in'); // the server's hello went through the predicate as 'in'
    expect(dirs).toContain('out');
    proxy.release();
    await until(() => serverGot.length === 3);
    expect(serverGot.slice(1)).toEqual([
      { type: 'mutation', n: 1 },
      { type: 'mutation', n: 2 },
    ]);
    await until(() => got.filter((f) => f.of === 'mutation').length === 2);
    ws.close();
  });

  it('dropFrames drops and inject delivers in both directions', async () => {
    proxy = await Proxy.start(targetUrl);
    proxy.dropFrames((f, dir) => dir === 'out' && (f as { type: string }).type === 'mutation');
    const { ws, got } = await client(proxy);
    ws.send(JSON.stringify({ type: 'mutation' }));
    proxy.inject({ type: 'sync_state_changed', out_of_band: true }, 'toClient');
    proxy.inject({ type: 'injected' }, 'toServer');
    await until(() => got.some((f) => f.type === 'sync_state_changed') && serverGot.length === 1);
    expect(serverGot).toEqual([{ type: 'injected' }]);
    ws.close();
  });

  it('close code and reason are forwarded both ways', async () => {
    proxy = await Proxy.start(targetUrl);
    const a = await client(proxy);
    const seen = new Promise<[number, string]>((r) =>
      a.ws.once('close', (c, why) => r([c, why.toString()]))
    );
    a.ws.send(JSON.stringify({ type: 'close_me' }));
    expect(await seen).toEqual([4001, 'space_reset']);
    const b = await client(proxy);
    b.ws.close(4002, 'bye');
    await until(() => serverClosed.some((c) => c.code === 4002));
    expect(serverClosed).toContainEqual({ code: 4002, reason: 'bye' });
  });

  it('closeClient(4000, member_removed) ⇒ the client sees code 4000 and that reason', async () => {
    proxy = await Proxy.start(targetUrl);
    const { ws } = await client(proxy);
    const seen = new Promise<[number, string]>((r) =>
      ws.once('close', (c, why) => r([c, why.toString()]))
    );
    proxy.closeClient(4000, 'member_removed');
    expect(await seen).toEqual([4000, 'member_removed']);
  });

  it('binary frames pass through unchanged', async () => {
    proxy = await Proxy.start(targetUrl);
    const ws = new WS(wsUrl(proxy));
    const bins: Buffer[] = [];
    ws.on('message', (d, binary) => {
      if (binary) bins.push(d as Buffer);
    });
    await new Promise((r) => ws.once('open', r));
    ws.send(Buffer.from([0, 1, 2, 255]));
    await until(() => bins.length === 1);
    expect([...bins[0]!]).toEqual([0, 1, 2, 255]);
    ws.close();
  });

  it('respondOnce replaces exactly one matching response', async () => {
    proxy = await Proxy.start(targetUrl);
    proxy.respondOnce('GET', '/api/v1/database/blob', {
      status: 422,
      body: 'nope',
      headers: { 'x-a': 'b' },
    });
    const first = await fetch(`${proxy.url}/database/blob?space_id=s`);
    expect(first.status).toBe(422);
    expect(first.headers.get('x-a')).toBe('b');
    expect(await first.text()).toBe('nope');
    const second = await fetch(`${proxy.url}/database/blob?space_id=s`);
    expect(second.status).toBe(200);
    expect(proxy.log.map((e) => e.status)).toEqual([422, 200]);
  });

  it('stripHeader removes X-Mutation-Version, `times` times', async () => {
    proxy = await Proxy.start(targetUrl);
    proxy.stripHeader('/api/v1/database/blob', 'X-Mutation-Version', { times: 1 });
    const a = await fetch(`${proxy.url}/database/blob`);
    const b = await fetch(`${proxy.url}/database/blob`);
    const other = await fetch(`${proxy.url}/database/state`);
    expect(a.headers.get('x-mutation-version')).toBeNull();
    expect(b.headers.get('x-mutation-version')).toBe('5');
    expect(other.headers.get('x-mutation-version')).toBe('5');
  });

  it('down() refuses connections, up() resumes on the same url', async () => {
    proxy = await Proxy.start(targetUrl);
    const { ws } = await client(proxy);
    const closed = new Promise((r) => ws.once('close', r));
    await proxy.down();
    await closed;
    await expect(fetch(`${proxy.url}/health`)).rejects.toThrow();
    await proxy.up();
    expect((await fetch(`${proxy.url}/health`)).status).toBe(200);
  });

  it('an upstream refusal of the upgrade is logged once with its status, no 502', async () => {
    const refusing = createServer();
    refusing.on('upgrade', (_req, socket) =>
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
    );
    await new Promise<void>((r) => refusing.listen(0, '127.0.0.1', r));
    try {
      proxy = await Proxy.start(`http://127.0.0.1:${(refusing.address() as AddressInfo).port}`);
      const ws = new WS(wsUrl(proxy));
      const status = await new Promise<number>((r) =>
        ws.once('unexpected-response', (_q, res) => r(res.statusCode ?? 0))
      );
      expect(status).toBe(403);
      await sleep(100);
      expect(proxy.log.map(({ method, path, status: s }) => `${method} ${path} ${s}`)).toEqual([
        'GET /api/v1/ws/sync 403',
      ]);
    } finally {
      await new Promise((r) => refusing.close(r));
    }
  });

  it('a client giving up before the upstream answers logs no 502', async () => {
    const sockets: import('node:stream').Duplex[] = [];
    const hanging = createServer();
    hanging.on('upgrade', (_req, socket) => {
      socket.resume();
      sockets.push(socket);
    }); // never answers; resumed to see the FIN
    await new Promise<void>((r) => hanging.listen(0, '127.0.0.1', r));
    try {
      proxy = await Proxy.start(`http://127.0.0.1:${(hanging.address() as AddressInfo).port}`);
      const ws = new WS(wsUrl(proxy));
      ws.on('error', () => {});
      await until(() => sockets.length === 1);
      const upstreamClosed = new Promise((r) => {
        sockets[0]!.once('end', r);
        sockets[0]!.once('close', r);
      });
      ws.terminate();
      await upstreamClosed; // the proxy tore its pending upstream attempt down
      await sleep(50);
      expect(proxy.log.filter((e) => e.status === 502)).toEqual([]);
      expect(proxy.wsUpgrades).toBe(1);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((r) => hanging.close(r));
    }
  });

  it('onlyAllowed lists the offending METHOD path strings', async () => {
    proxy = await Proxy.start(targetUrl);
    await fetch(`${proxy.url}/profile`);
    await fetch(`${proxy.url}/database/blob`, { method: 'POST', body: 'x' });
    await fetch(`${proxy.url}/budget-spaces/abc/members`);
    expect(
      proxy.onlyAllowed(['GET /api/v1/profile', /^GET \/api\/v1\/budget-spaces(\/|$)/])
    ).toEqual(['POST /api/v1/database/blob']);
  });
});
