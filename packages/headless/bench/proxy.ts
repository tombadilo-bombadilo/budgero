import {
  createServer,
  request,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import WS, { WebSocketServer } from 'ws';

export type Dir = 'in' | 'out'; // 'in' = server → client
export type FramePred = (frame: unknown, dir: Dir) => boolean;
export interface LogEntry {
  method: string;
  path: string;
  status: number;
  at: number;
  /** WS upgrades only */ query?: string;
  origin?: string;
}
interface Canned {
  status: number;
  body?: string | Uint8Array;
  headers?: Record<string, string>;
}
interface Pair {
  client: WS;
  server: WS;
}
export interface ProxyOpts {
  /**
   * A fresh X-Forwarded-For per HTTP request. The server rate-limits auth per client IP (~10, then one per
   * 10 s, keyed on X-Forwarded-For) and the bench relaunches the headless hundreds of times from one IP.
   */
  spreadClientIps?: boolean;
}

/** Close codes a peer may send (1005/1006/1015 are reserved for "none"/"abnormal"). */
const sendable = (code: number) =>
  (code >= 1000 && code <= 1003) ||
  (code >= 1007 && code <= 1014) ||
  (code >= 3000 && code <= 4999);

/**
 * WebSocket-aware reverse proxy for the bench: every HTTP call and WS upgrade is recorded in `log`
 * (path = full pathname, no query; upgrades as `GET … 101`), WS text frames go through the hooks.
 */
export class Proxy {
  readonly log: LogEntry[] = [];

  wsUpgrades = 0;

  private readonly pairs = new Set<Pair>();

  private readonly sockets = new Set<Socket>();

  private readonly holds: FramePred[] = [];

  private readonly drops: FramePred[] = [];

  private held: { pair: Pair; dir: Dir; raw: string }[] = [];

  private readonly canned: { method: string; path: string; res: Canned }[] = [];

  private readonly strips: { prefix: string; name: string; times: number }[] = [];

  private readonly wss = new WebSocketServer({ noServer: true });

  private server!: Server;

  private port = 0;

  private constructor(
    private readonly target: string,
    private readonly opts: ProxyOpts
  ) {}

  static async start(target: string, opts: ProxyOpts = {}): Promise<Proxy> {
    const p = new Proxy(target.replace(/\/+$/, ''), opts);
    await p.up();
    return p;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/api/v1`;
  }

  holdFrames(pred: FramePred): void {
    this.holds.push(pred);
  }

  dropFrames(pred: FramePred): void {
    this.drops.push(pred);
  }

  /** Stops holding and forwards every held frame in arrival order. */
  release(): void {
    this.holds.length = 0;
    const { held } = this;
    this.held = [];
    for (const h of held) this.forward(h.pair, h.dir, h.raw);
  }

  inject(frame: unknown, dir: 'toClient' | 'toServer'): void {
    const raw = JSON.stringify(frame);
    for (const pair of this.pairs) this.forward(pair, dir === 'toClient' ? 'in' : 'out', raw);
  }

  /** Closes every client-side socket with this close frame (a server-initiated close, e.g. member_removed). */
  closeClient(code: number, reason: string): void {
    for (const pair of this.pairs) pair.client.close(code, reason);
  }

  respondOnce(method: string, path: string, res: Canned): void {
    this.canned.push({ method, path, res });
  }

  /** Forgets every canned response not consumed yet. */
  clearCanned(): void {
    this.canned.length = 0;
  }

  stripHeader(pathPrefix: string, name: string, opts: { times?: number } = {}): void {
    this.strips.push({
      prefix: pathPrefix,
      name: name.toLowerCase(),
      times: opts.times ?? Infinity,
    });
  }

  /** `METHOD path` of every logged call matching none of `allowed` (strings match exactly). */
  onlyAllowed(allowed: (string | RegExp)[]): string[] {
    return this.log
      .map((e) => `${e.method} ${e.path}`)
      .filter((s) => !allowed.some((a) => (typeof a === 'string' ? a === s : a.test(s))));
  }

  /** Closes the listener and every open connection: clients see ECONNREFUSED until up(). */
  async down(): Promise<void> {
    if (!this.server?.listening) return;
    const closed = new Promise<void>((r) => this.server.close(() => r()));
    for (const pair of this.pairs) {
      pair.client.terminate();
      pair.server.terminate();
    }
    this.pairs.clear();
    this.held = [];
    for (const s of this.sockets) s.destroy();
    this.server.closeAllConnections();
    await closed;
  }

  /** (Re)listens on the same port. */
  async up(): Promise<void> {
    if (this.server?.listening) return;
    this.server = createServer((req, res) => this.onRequest(req, res));
    this.server.on('upgrade', (req, socket: Socket, head) => this.onUpgrade(req, socket, head));
    this.server.on('connection', (s) => {
      this.sockets.add(s);
      s.once('close', () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, '127.0.0.1', () => resolve());
    });
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await this.down();
    this.wss.close();
  }

  private record(
    method: string,
    path: string,
    status: number,
    extra: Pick<LogEntry, 'query' | 'origin'> = {}
  ): void {
    this.log.push({ method, path, status, at: Date.now(), ...extra });
  }

  private onRequest(req: IncomingMessage, res: import('node:http').ServerResponse): void {
    const method = req.method ?? 'GET';
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const i = this.canned.findIndex((c) => c.method === method && c.path === path);
    if (i >= 0) {
      const { res: c } = this.canned.splice(i, 1)[0]!;
      req.resume();
      this.record(method, path, c.status);
      res.writeHead(c.status, c.headers ?? {});
      res.end(c.body);
      return;
    }
    const fwd: OutgoingHttpHeaders = { ...req.headers, host: new URL(this.target).host };
    if (this.opts.spreadClientIps)
      fwd['x-forwarded-for'] =
        `10.${(Math.random() * 256) | 0}.${(Math.random() * 256) | 0}.${(Math.random() * 256) | 0}`;
    const up = request(this.target + (req.url ?? '/'), { method, headers: fwd }, (ur) => {
      const headers: OutgoingHttpHeaders = { ...ur.headers };
      for (const s of this.strips) {
        if (s.times > 0 && path.startsWith(s.prefix) && s.name in headers) {
          delete headers[s.name];
          s.times--;
        }
      }
      this.record(method, path, ur.statusCode ?? 0);
      res.writeHead(ur.statusCode ?? 502, headers);
      ur.pipe(res);
    });
    up.on('error', () => {
      this.record(method, path, 502);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  }

  private onUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): void {
    const u = new URL(req.url ?? '/', 'http://x');
    const path = u.pathname;
    const extra = { query: u.search, origin: req.headers.origin };
    this.wsUpgrades++;
    const headers: Record<string, string> = {};
    if (req.headers.origin) headers.Origin = req.headers.origin;
    const server = new WS(this.target.replace(/^http/, 'ws') + (req.url ?? '/'), { headers });
    // set before every terminate(): ws emits 'error' when a CONNECTING socket is terminated
    let done = false;
    server.once('unexpected-response', (_r, ur) => {
      done = true;
      this.record('GET', path, ur.statusCode ?? 0, extra);
      socket.end(
        `HTTP/1.1 ${ur.statusCode} ${ur.statusMessage ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
      );
      ur.resume();
      server.terminate();
    });
    // client gave up before upstream answered. resume: a paused socket never reads the FIN (a client
    // sends nothing before the 101); 'end' too: http sockets are half-open, so FIN alone is no 'close'
    socket.resume();
    const gaveUp = () => {
      if (done) return;
      done = true;
      server.terminate();
      socket.destroy();
    };
    socket.once('end', gaveUp);
    socket.once('close', gaveUp);
    server.on('error', () => {
      if (done) return;
      done = true;
      this.record('GET', path, 502, extra);
      socket.destroy();
    });
    server.once('open', () => {
      done = true;
      this.record('GET', path, 101, extra);
      this.wss.handleUpgrade(req, socket, head, (client) => {
        const pair = { client, server };
        this.pairs.add(pair);
        server.on('message', (d, bin) => this.onFrame(pair, 'in', d, bin));
        client.on('message', (d, bin) => this.onFrame(pair, 'out', d, bin));
        const closeOther = (other: WS) => (code: number, reason: Buffer) => {
          this.pairs.delete(pair);
          // a reserved code (1005 none / 1006 abnormal) cannot be sent: mirror it as an abrupt drop
          if (other.readyState === WS.OPEN && sendable(code)) other.close(code, reason.toString());
          else other.terminate();
        };
        server.on('close', closeOther(client));
        client.on('close', closeOther(server));
        client.on('error', () => client.terminate());
      });
    });
  }

  private onFrame(pair: Pair, dir: Dir, data: WS.RawData, binary: boolean): void {
    // binary frames bypass hold/drop: the sync protocol is JSON text
    if (binary) return void (dir === 'in' ? pair.client : pair.server).send(data);
    const raw = data.toString();
    let frame: unknown;
    try {
      frame = JSON.parse(raw);
    } catch {
      return this.forward(pair, dir, raw); // not JSON: no hooks
    }
    if (this.drops.some((p) => p(frame, dir))) return;
    if (this.holds.some((p) => p(frame, dir))) return void this.held.push({ pair, dir, raw });
    this.forward(pair, dir, raw);
  }

  private forward(pair: Pair, dir: Dir, raw: string): void {
    const to = dir === 'in' ? pair.client : pair.server;
    if (to.readyState === WS.OPEN) to.send(raw);
  }
}
