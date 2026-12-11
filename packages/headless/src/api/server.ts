import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { roleAllows, type Role, type Token } from '../config.js';
import { log } from '../logging.js';
import { writeApiPort } from '../api-port.js';
import type { ApiCtx, ApiServer } from '../startup.js';
import { json, NOT_FOUND, NOT_READY, type Kind, type Result, type Route } from './result.js';
import { adminRoutes } from './routes-admin.js';
import { readRoutes, readsOpen } from './routes-read.js';
import { statusRoutes, trackLiveSince } from './routes-status.js';
import { writeRoutes } from './routes-write.js';

// any other method or path is a 404
const ROUTES: Route[] = [...statusRoutes, ...readRoutes, ...adminRoutes, ...writeRoutes];
const NEED: Record<Exclude<Kind, 'healthz'>, Role> = {
  status: 'read',
  mutation: 'read',
  read: 'read',
  write: 'write',
  admin: 'admin',
};

/** Constant-time over every configured token: no early exit, lengths equalised before compare. */
export function matchToken(header: string | undefined, tokens: Token[]): Token | undefined {
  const m = /^Bearer ([^\s]+)$/i.exec(header ?? ''); // scheme is case-insensitive (RFC 9110)
  if (!m) return undefined;
  const given = Buffer.from(m[1]!);
  let found: Token | undefined;
  for (const t of tokens) {
    const want = Buffer.from(t.token);
    const len = Math.max(given.length, want.length);
    const a = Buffer.alloc(len);
    const b = Buffer.alloc(len);
    given.copy(a);
    want.copy(b);
    const same = timingSafeEqual(a, b) && given.length === want.length;
    if (same && !found) found = t;
  }
  return found;
}

type Hit = { kind: Kind; route: Route; params: string[] };

function find(method: string, path: string): Hit | undefined {
  for (const route of ROUTES) {
    const m = route.path.exec(path);
    if (!m || route.method !== method) continue;
    try {
      return { kind: route.kind, route, params: m.slice(1).map(decodeURIComponent) };
    } catch {
      return undefined; // malformed %-escape
    }
  }
  return undefined;
}

/** Route × state, then auth, then the handler. */
async function dispatch(ctx: ApiCtx, req: IncomingMessage): Promise<Result> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const hit = find(req.method ?? 'GET', url.pathname);
  if (!hit) return NOT_FOUND;
  const { kind, route, params } = hit;
  const { state } = ctx.sm;
  const run = () => route.handle(ctx, params, url.searchParams, req);
  if (kind === 'healthz') return run();
  if (state === 'not_configured') {
    if (kind === 'status') return run(); // no auth: there are no tokens yet
    return kind === 'read' || kind === 'write' ? NOT_READY : NOT_FOUND;
  }
  const token = matchToken(req.headers.authorization, ctx.tokens);
  if (!token) return json(401, { error: 'unauthorized' });
  if (!roleAllows(token.role, NEED[kind])) return json(403, { error: 'role' });
  // read-only has no writes: without this a write would apply in memory, sit unsendable in the outbox (the
  // send window refuses it) and the next start would exit 1 outbox_in_readonly. After auth: a bad token is a 401
  if (kind === 'write' && ctx.config?.readOnly) return json(403, { error: 'read_only' });
  if (kind === 'read' && !readsOpen(ctx)) return NOT_READY;
  if (kind === 'admin') {
    if (state === 'shutting_down') return json(503, { error: 'shutting_down' });
    if (route.states && !route.states.includes(state)) return json(409, { error: 'state' });
  }
  return run();
}

function send(res: ServerResponse, r: Result): void {
  const binary = r.body instanceof Uint8Array;
  const body = binary ? (r.body as Uint8Array) : JSON.stringify(r.body);
  res.writeHead(r.status, {
    'content-type': binary ? 'application/octet-stream' : 'application/json',
    'content-length': Buffer.byteLength(body),
  });
  if (r.after) {
    let ran = false;
    const run = () => {
      if (ran) return;
      ran = true;
      clearTimeout(fallback);
      r.after!();
    };
    const fallback = setTimeout(run, 2_000); // neither event came: never hang the exit
    if (res.destroyed)
      run(); // the client left while the handler ran: 'close' already fired
    else res.once('finish', run).once('close', run);
  }
  res.end(body);
}

export async function startApi(ctx: ApiCtx): Promise<ApiServer & { port: number }> {
  trackLiveSince(ctx);
  const server = createServer((req, res) => {
    // bodies are read only by write handlers (never logged); resume discards whatever is left
    dispatch(ctx, req)
      .finally(() => req.resume())
      .then(
        (r) => send(res, r),
        (err) => {
          log('error', 'api handler failed', {
            err,
            route: new URL(req.url ?? '/', 'http://localhost').pathname,
          });
          send(res, json(500, { error: 'internal' }));
        }
      );
  });
  server.headersTimeout = 20_000; // a slow client must not hold a socket for the 300 s default
  server.requestTimeout = 30_000;
  // port 0 is a local supervisor's worker (the CLI): loopback only, on whatever port is free
  const ephemeral = ctx.port === 0;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // '::' is dual-stack: some container networks resolve localhost and service names to IPv6 (::1) first
    server.listen(ctx.port, ephemeral ? '127.0.0.1' : '::', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  if (ephemeral) await writeApiPort(ctx.dir, port);
  log('info', 'api listening', { port });
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
