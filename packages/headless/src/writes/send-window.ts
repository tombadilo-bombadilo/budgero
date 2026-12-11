import type { WsMessage } from '@budgero/runtime';
import { crashAt } from '../crash-points.js';
import { log } from '../logging.js';
import { releaseHeldFrames } from '../platform/websocket.js';

export type NackAction =
  'ignore' | { kind: 'last_nack' } | { kind: 'block'; id: string } | { kind: 'version_mismatch' };

/** `/v1/status` live nack fields; `divergent` is also set by startup step 5. */
export interface NackStatus {
  last: { id: string; code: string; at: string } | null;
  divergent: boolean;
}

const TRANSIENT = new Set(['storage_error', 'internal']);

/**
 * Outbound rules: a `mutation` frame goes out only when its id heads the outbox queue (send window
 * of 1; implicit acks count because they remove the id) and the `reordered` latch is open.
 */
export class SendWindow {
  private latched = false;

  private blocked = false;

  private sent: string | undefined; // last mutation id released to the wire

  constructor(private readonly d: { queueOrder(): string[]; readOnly: boolean }) {}

  onFrameOut(frame: WsMessage): 'send' | 'hold' | 'refuse' {
    if (frame.type === 'catch_up_request') return 'send';
    if (frame.type !== 'mutation' || this.d.readOnly) return 'refuse';
    const id = frame.id ?? frame.mutationId;
    if (this.latched || id === undefined || id !== this.d.queueOrder()[0]) return 'hold';
    this.sent = id;
    crashAt('after_outbox_add_before_send', this.d.queueOrder().length);
    return 'send';
  }

  /** After `reordered` (and on a blocking nack): no mutation frame until exit. */
  closeLatch(): void {
    this.latched = true;
  }

  /** Called on every dequeue: the new head, if already held, goes out now. */
  onDequeued(): void {
    releaseHeldFrames((f) => this.onFrameOut(f) === 'send');
  }

  /** The mutation frame on the wire: the last one sent, while still in the queue. */
  outstanding(): string | undefined {
    return this.sent !== undefined && this.d.queueOrder().includes(this.sent)
      ? this.sent
      : undefined;
  }

  /** `code` is the runtime's normalised `invalid|format_too_new|storage_error|internal|other`. */
  onNack(id: string, code: string): NackAction {
    if (this.blocked) return 'ignore'; // halted: the first blocking nack already decided
    if (code === 'format_too_new') return { kind: 'version_mismatch' };
    if (TRANSIENT.has(code)) return { kind: 'last_nack' };
    const target = id || this.outstanding(); // empty id: unparseable frame, pinned on the one outstanding
    if (target === undefined) {
      log('warn', 'empty-id nack with no mutation frame outstanding', { code });
      return { kind: 'last_nack' };
    }
    this.blocked = true;
    this.latched = true;
    return { kind: 'block', id: target };
  }
}
