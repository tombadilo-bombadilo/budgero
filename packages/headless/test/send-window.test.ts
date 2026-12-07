import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WsMessage } from '@budgero/runtime';

// held frames of a fake socket: releaseHeldFrames sends the ones matching the predicate
const held: WsMessage[] = [];
const wire: string[] = [];
vi.mock('../src/platform/websocket.js', () => ({
  releaseHeldFrames: (pred: (f: WsMessage) => boolean) => {
    for (const f of [...held])
      if (pred(f)) {
        wire.push(f.id!);
        held.splice(held.indexOf(f), 1);
      }
  },
}));
vi.mock('../src/logging.js', () => ({ log: vi.fn() }));

const { configureCrashPoints } = await import('../src/crash-points.js');
const { SendWindow } = await import('../src/writes/send-window.js');

const m = (id: string) => ({ type: 'mutation', id }) as WsMessage;
let queue: string[];
const win = (readOnly = false) => new SendWindow({ queueOrder: () => queue, readOnly });
/** What the shim does with onFrameOut's verdict. */
const send = (w: InstanceType<typeof SendWindow>, f: WsMessage) => {
  const v = w.onFrameOut(f);
  if (v === 'send') wire.push(f.id!);
  else if (v === 'hold') held.push(f);
  return v;
};

beforeEach(() => {
  queue = ['a', 'b'];
  held.length = 0;
  wire.length = 0;
});

describe('send window', () => {
  it('second queued frame held until the first dequeues, then sent', () => {
    const w = win();
    expect(send(w, m('a'))).toBe('send');
    expect(send(w, m('b'))).toBe('hold');
    w.onDequeued(); // a dequeue that is not a's: b still not head
    expect(wire).toEqual(['a']);
    queue = ['b'];
    w.onDequeued();
    expect(wire).toEqual(['a', 'b']);
    expect(held).toEqual([]);
  });

  it('frame for a non-head id held', () => {
    expect(win().onFrameOut(m('b'))).toBe('hold');
    expect(win().onFrameOut(m('zz'))).toBe('hold');
    expect(win().onFrameOut({ type: 'mutation' } as WsMessage)).toBe('hold');
  });

  it('after closeLatch nothing is sent, even the head', () => {
    const w = win();
    w.closeLatch();
    expect(send(w, m('a'))).toBe('hold');
    queue = ['a'];
    w.onDequeued();
    expect(wire).toEqual([]);
  });

  it('read-only refuses mutation frames (unchanged)', () => {
    expect(win(true).onFrameOut(m('a'))).toBe('refuse');
    expect(win().onFrameOut({ type: 'key_rotation' } as WsMessage)).toBe('refuse');
  });

  it('catch_up_request always sent', () => {
    const w = win(true);
    w.closeLatch();
    expect(w.onFrameOut({ type: 'catch_up_request' } as WsMessage)).toBe('send');
  });

  it('outstanding = last sent id while still queued', () => {
    const w = win();
    expect(w.outstanding()).toBeUndefined();
    send(w, m('a'));
    expect(w.outstanding()).toBe('a');
    queue = ['b'];
    expect(w.outstanding()).toBeUndefined();
  });
});

describe('nacks', () => {
  it('storage_error / internal ⇒ last_nack', () => {
    expect(win().onNack('a', 'storage_error')).toEqual({ kind: 'last_nack' });
    expect(win().onNack('a', 'internal')).toEqual({ kind: 'last_nack' });
    expect(win().onNack('', 'internal')).toEqual({ kind: 'last_nack' });
  });

  it('format_too_new ⇒ version_mismatch', () => {
    expect(win().onNack('a', 'format_too_new')).toEqual({ kind: 'version_mismatch' });
  });

  it('invalid / other ⇒ block that id, then latch closed and later nacks ignored', () => {
    const w = win();
    expect(w.onNack('a', 'other')).toEqual({ kind: 'block', id: 'a' });
    expect(w.onFrameOut(m('a'))).toBe('hold');
    expect(w.onNack('b', 'invalid')).toBe('ignore');
    expect(win().onNack('a', 'invalid')).toEqual({ kind: 'block', id: 'a' });
  });

  it('empty-id invalid with one outstanding frame ⇒ blocks that id', () => {
    const w = win();
    send(w, m('a'));
    expect(w.onNack('', 'invalid')).toEqual({ kind: 'block', id: 'a' });
  });

  it('empty-id invalid with none outstanding ⇒ last_nack only', () => {
    expect(win().onNack('', 'invalid')).toEqual({ kind: 'last_nack' });
  });
});

describe('send window crash point', () => {
  it('after_outbox_add_before_send fires once when a mutation is released, with the queue size', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const dir = mkdtempSync(join(tmpdir(), 'sw-'));
    configureCrashPoints({ dir, point: 'after_outbox_add_before_send' });
    const w = win();
    expect(w.onFrameOut(m('b'))).toBe('hold');
    expect(exit).not.toHaveBeenCalled();
    expect(w.onFrameOut(m('a'))).toBe('send');
    expect(exit).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(join(dir, 'exit-info'), 'utf8')).outbox_size).toBe(2);
    configureCrashPoints({ dir });
    vi.restoreAllMocks();
  });
});
