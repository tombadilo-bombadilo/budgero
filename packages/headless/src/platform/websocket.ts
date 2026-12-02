import type { IncomingMessage } from 'node:http';
import { SYNC_PROTOCOL_VERSION, type WsMessage } from '@budgero/runtime';
import WS from 'ws';
import { log } from '../logging.js';

export class ReadOnlyFrameError extends Error {
  constructor(readonly frameType: string) {
    super(`read-only: refused outbound ${frameType} frame`);
    this.name = 'ReadOnlyFrameError';
  }
}

export class RefusedFrameError extends Error {
  constructor(readonly frameType: string) {
    super(`refused outbound ${frameType} frame`);
    this.name = 'RefusedFrameError';
  }
}

export interface WebSocketShimOptions {
  origin: string;
  onOpen(): void;
  onUpgradeStatus(status: number): void;
  onCloseReason(reason: string, code: number): void;
  onFrameIn(frame: WsMessage): void;
}

export function buildWebSocketUrl(
  baseUrl: string,
  spaceId: string,
  token: string,
  clientSession: string
): string {
  const u = new URL(`${baseUrl.replace(/\/+$/, '')}/ws/sync`);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.search = new URLSearchParams({
    token,
    space_id: spaceId,
    protocol: String(SYNC_PROTOCOL_VERSION),
    client_session: clientSession,
  }).toString();
  return u.toString();
}

type Listener = (ev: unknown) => void;

export function installWebSocketShim(opts: WebSocketShimOptions): void {
  class ShimWebSocket {
    static readonly CONNECTING = 0;

    static readonly OPEN = 1;

    static readonly CLOSING = 2;

    static readonly CLOSED = 3;

    onopen: Listener | null = null;

    onmessage: Listener | null = null;

    onclose: Listener | null = null;

    onerror: Listener | null = null;

    private readonly ws: WS;

    private readonly listeners = new Map<string, Set<Listener>>();

    private done = false;

    private status: number = WS.CONNECTING;

    constructor(url: string) {
      this.ws = new WS(url, { headers: { Origin: opts.origin } });
      this.ws.on('open', () => {
        this.status = WS.OPEN;
        opts.onOpen();
        this.emit('open', {});
      });
      this.ws.on('message', (data: WS.RawData) => {
        const text = data.toString();
        let frame: WsMessage | undefined;
        try {
          frame = JSON.parse(text) as WsMessage;
        } catch (e) {
          // never log e.message: JSON.parse quotes part of the input
          log('warn', 'ws inbound frame not parseable', {
            error: (e as Error).name,
            length: text.length,
          });
        }
        try {
          if (frame) opts.onFrameIn(frame);
        } catch (e) {
          // pass-through to the transport is unconditional; never log the payload
          log('error', 'onFrameIn threw', { error: (e as Error)?.name, type: frame?.type });
        } finally {
          this.emit('message', { data: text });
        }
      });
      this.ws.on('unexpected-response', (req: unknown, res: IncomingMessage) => {
        opts.onUpgradeStatus(res.statusCode ?? 0);
        res.destroy();
        (req as { destroy(): void }).destroy();
        this.finish('', 1006);
      });
      this.ws.on('error', () => this.emit('error', {}));
      this.ws.on('close', (code: number, reason: Buffer) => this.finish(reason.toString(), code));
    }

    get readyState(): number {
      return this.status;
    }

    private finish(reason: string, code: number): void {
      if (this.done) return;
      this.done = true;
      this.status = WS.CLOSED;
      opts.onCloseReason(reason, code);
      this.emit('close', { code, reason });
    }

    private emit(type: string, ev: unknown): void {
      const direct = (this as unknown as Record<string, Listener | null>)[`on${type}`];
      direct?.(ev);
      for (const l of this.listeners.get(type) ?? []) l(ev);
    }

    addEventListener(type: string, l: Listener): void {
      const set = this.listeners.get(type) ?? new Set<Listener>();
      set.add(l);
      this.listeners.set(type, set);
    }

    removeEventListener(type: string, l: Listener): void {
      this.listeners.get(type)?.delete(l);
    }

    /** Only catch_up_request goes out: a read-only client never puts a mutation (or key/password) frame on the wire. */
    send(data: string): void {
      const frame = JSON.parse(data) as WsMessage;
      if (frame.type === 'catch_up_request') return this.ws.send(data);
      if (frame.type === 'mutation') throw new ReadOnlyFrameError(frame.type);
      throw new RefusedFrameError(frame.type);
    }

    close(code?: number, reason?: string): void {
      if (this.status === WS.CLOSED) return;
      this.status = WS.CLOSING;
      if (this.ws.readyState === WS.CONNECTING) this.ws.terminate();
      else this.ws.close(code, reason);
    }
  }

  (globalThis as unknown as { WebSocket: unknown }).WebSocket = ShimWebSocket;
}
