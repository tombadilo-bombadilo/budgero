// `budgero mcp`: stdio (default) or Streamable HTTP on 127.0.0.1 with a bearer token.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { readTextOrUndefined, writePrivateFile } from '../paths.js';
import { buildMcpServer, type McpContext } from './tools.js';

export const DEFAULT_HTTP_PORT = 8790;
export const HTTP_TOKEN_FILE = 'mcp-http.token';

export async function runStdio(ctx: McpContext): Promise<{ closed: Promise<void> }> {
  const server = buildMcpServer(ctx);
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    transport.onclose = () => resolve();
    process.stdin.once('end', () => resolve());
    process.stdin.once('close', () => resolve());
  });
  await server.connect(transport);
  return { closed };
}

/** The HTTP bearer token: kept in the profile so client configs keep working across restarts. */
export function httpToken(dir: string, rotate: boolean): string {
  const path = join(dir, HTTP_TOKEN_FILE);
  const cur = readTextOrUndefined(path)?.trim();
  if (cur && !rotate && /^[A-Za-z0-9_-]{32,}$/.test(cur)) return cur;
  const token = randomBytes(32).toString('base64url');
  writePrivateFile(path, `${token}\n`);
  return token;
}

function bearerOk(req: IncomingMessage, token: string): boolean {
  const h = req.headers.authorization ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return false;
  const a = Buffer.from(m[1]!.trim());
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function deny(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

/** Stateless Streamable HTTP: one MCP server + transport per request, at POST /mcp. */
export function startHttp(ctx: McpContext, port: number, token: string): Promise<Server> {
  const http = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/mcp') return deny(res, 404, 'not found (the endpoint is /mcp)');
      // a browser page must not drive the server (DNS rebinding, CSRF): only local origins, always the token
      const { origin } = req.headers;
      if (origin && !LOCAL_ORIGIN.test(origin)) return deny(res, 403, 'origin not allowed');
      if (!bearerOk(req, token)) {
        res.setHeader('www-authenticate', 'Bearer');
        return deny(res, 401, 'missing or wrong bearer token');
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST');
        return deny(res, 405, 'method not allowed (stateless server: POST only)');
      }
      const server = buildMcpServer(ctx);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      try {
        await server.connect(transport);
        await transport.handleRequest(req, res);
      } catch {
        if (!res.headersSent) deny(res, 500, 'internal error');
      }
    })();
  });
  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, '127.0.0.1', () => resolve(http));
  });
}
