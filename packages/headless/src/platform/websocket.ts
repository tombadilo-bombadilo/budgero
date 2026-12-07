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
  /** `false` hands mutation frames to onFrameOut; absent or true ⇒ every mutation frame is refused. */
  readOnly?: boolean;
  onOpen(): void;
  onUpgradeStatus(status: number): void;
  onCloseReason(reason: string, code: number): void;
  /** Mutation frames only (writes enabled): send now, hold until releaseHeldFrames, or refuse. */
  onFrameOut?(frame: WsMessage): 'send' | 'hold' | 'refuse';
  onFrameIn(frame: WsMessage): void;
  /** A mutation frame just went on the wire (no ack yet). */
  onMutationSent?(): void;
}

interface Held {
  key: string | undefined;
  raw: string;
  frame: WsMessage;
}
interface ShimSocket {
  readyState: number;
  held: Held[];
  sendRaw(raw: string): void;
}

const live = new Set<ShimSocket>();

/** Sends held frames (all sockets, in hold order) matching `pred`; the rest stay held. */
export function releaseHeldFrames(pred: (frame: WsMessage) => boolean = () => true): void {
  for (const s of live) {
    if (s.readyState !== WS.OPEN) continue;
    const keep: Held[] = [];
    for (const h of s.held) {
      if (pred(h.frame)) s.sendRaw(h.raw);
      else keep.push(h);
    }
    s.held = keep;
  }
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
  class ShimWebSocket implements ShimSocket {
    static readonly CONNECTING = 0;

    static readonly OPEN = 1;

    static readonly CLOSING = 2;

    static readonly CLOSED = 3;

    onopen: Listener | null = null;

    onmessage: Listener | null = null;

    onclose: Listener | null = null;

    onerror: Listener | null = null;

    held: Held[] = [];

    private readonly ws: WS;

    private readonly listeners = new Map<string, Set<Listener>>();

    private done = false;

    private status: number = WS.CONNECTING;

    constructor(url: string) {
      this.ws = new WS(url, { headers: { Origin: opts.origin } });
      live.add(this);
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
      this.held = [];
      live.delete(this);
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

    sendRaw(raw: string): void {
      this.ws.send(raw);
      if (opts.onMutationSent && (JSON.parse(raw) as WsMessage).type === 'mutation')
        opts.onMutationSent();
    }

    /** catch_up_request, and mutation frames the send window lets out; key/password frames never go on the wire. */
    send(data: string): void {
      const frame = JSON.parse(data) as WsMessage;
      if (frame.type === 'catch_up_request') return this.sendRaw(data);
      if (frame.type !== 'mutation') throw new RefusedFrameError(frame.type);
      if (opts.readOnly !== false || !opts.onFrameOut) throw new ReadOnlyFrameError(frame.type);
      const verdict = opts.onFrameOut(frame);
      if (verdict === 'send') return this.sendRaw(data);
      if (verdict === 'refuse') throw new RefusedFrameError(frame.type);
      if (this.status === WS.CLOSED) return log('debug', 'ws held frame dropped: socket closed');
      const key = frame.mutationId ?? frame.id;
      if (key === undefined || !this.held.some((h) => h.key === key)) {
        this.held.push({ key, raw: data, frame });
      }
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
