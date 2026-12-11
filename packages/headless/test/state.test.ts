import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { StateMachine } from '../src/state.js';

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('StateMachine exit precedence', () => {
  it('the first scheduled exit wins: a later 77 or 78 is ignored', () => {
    const sm = new StateMachine();
    expect(sm.scheduleExit(77, 'r')).toBe(true);
    expect(sm.scheduleExit(77, 'r2')).toBe(false);
    expect(sm.scheduleExit(78, 'x')).toBe(false);
    expect(sm.scheduled).toEqual({ code: 77, reason: 'r' });
  });
  it('77 then 75 ⇒ 75', () => {
    const sm = new StateMachine();
    expect(sm.scheduleExit(77, 'restore')).toBe(true);
    expect(sm.scheduleExit(75, 'reordered')).toBe(true);
    expect(sm.scheduled).toEqual({ code: 75, reason: 'reordered' });
  });
  it('75 then 77 ⇒ stays 75', () => {
    const sm = new StateMachine();
    sm.scheduleExit(75, 'a');
    expect(sm.scheduleExit(77, 'b')).toBe(false);
    expect(sm.scheduled).toEqual({ code: 75, reason: 'a' });
  });
  it('76 then 75 ⇒ 75 (replaces)', () => {
    const sm = new StateMachine();
    sm.scheduleExit(76, 'throw');
    expect(sm.scheduleExit(75, 'drain')).toBe(true);
    expect(sm.scheduled?.code).toBe(75);
  });
  it('75 then 76 ⇒ stays 75, returns false', () => {
    const sm = new StateMachine();
    sm.scheduleExit(75, 'drain');
    expect(sm.scheduleExit(76, 'throw')).toBe(false);
    expect(sm.scheduled?.code).toBe(75);
  });
  it('77 then 76 ⇒ 76; same code again ⇒ false', () => {
    const sm = new StateMachine();
    sm.scheduleExit(77, 'r');
    expect(sm.scheduleExit(76, 't')).toBe(true);
    expect(sm.scheduleExit(76, 't2')).toBe(false);
    expect(sm.scheduled).toEqual({ code: 76, reason: 't' });
  });
  it('78/1/143 only when nothing is scheduled', () => {
    const sm = new StateMachine();
    sm.scheduleExit(77, 'r');
    expect(sm.scheduleExit(78, 'x')).toBe(false);
    const sm2 = new StateMachine();
    expect(sm2.scheduleExit(78, 'retry')).toBe(true);
    expect(sm2.scheduleExit(1, 'x')).toBe(false);
    expect(sm2.scheduleExit(77, 'x')).toBe(false);
    expect(sm2.scheduleExit(75, 'x')).toBe(false);
  });
  it('halt() after scheduleExit(77) ⇒ halted, scheduled null', () => {
    const sm = new StateMachine();
    sm.scheduleExit(77, 'a');
    sm.halt('restore_failed');
    expect(sm.state).toBe('halted');
    expect(sm.scheduled).toBeNull();
    expect(sm.haltReason).toBe('restore_failed');
  });
  it('scheduleExit after halt ⇒ false, stays halted', () => {
    const sm = new StateMachine();
    sm.halt('auth_failed');
    expect(sm.scheduleExit(77, 'r')).toBe(false);
    expect(sm.scheduled).toBeNull();
    expect(sm.state).toBe('halted');
  });
});

describe('StateMachine halt edge cases', () => {
  it('halt while shutting_down still blocks later scheduleExit', () => {
    const sm = new StateMachine();
    sm.set('shutting_down');
    sm.halt('restore_failed');
    expect(sm.scheduleExit(77, 'r')).toBe(false);
    expect(sm.scheduled).toBeNull();
  });
  it('a second halt keeps the first haltReason', () => {
    const sm = new StateMachine();
    sm.halt('auth_failed');
    sm.halt('restore_failed');
    expect(sm.haltReason).toBe('auth_failed');
  });
});

describe('StateMachine set()', () => {
  it('notifies listeners with (state, prev, reason)', () => {
    const sm = new StateMachine();
    const calls: unknown[] = [];
    sm.onStateChange((s, p, r) => calls.push([s, p, r]));
    sm.set('bootstrapping');
    sm.set('live', 'ok');
    expect(calls).toEqual([
      ['bootstrapping', 'not_configured', undefined],
      ['live', 'bootstrapping', 'ok'],
    ]);
  });
  it('set() to live after an exit is scheduled is ignored; set(shutting_down) is not', () => {
    const sm = new StateMachine();
    sm.set('restoring');
    sm.scheduleExit(77, 'out_of_band');
    sm.set('live');
    expect(sm.state).toBe('restoring');
    sm.set('shutting_down');
    expect(sm.state).toBe('shutting_down');
    sm.set('live');
    expect(sm.state).toBe('shutting_down');
  });
  it('set() after halt is ignored except shutting_down', () => {
    const sm = new StateMachine();
    sm.halt('auth_failed');
    sm.set('live');
    expect(sm.state).toBe('halted');
    sm.set('shutting_down');
    expect(sm.state).toBe('shutting_down');
  });
});

describe('StateMachine episodes', () => {
  it('openEpisode keeps the first priorState across a second open', () => {
    const sm = new StateMachine();
    sm.openEpisode('live');
    sm.openEpisode('bootstrapping');
    expect(sm.episode).toEqual({ priorState: 'live', applyDirty: true, queuedAtRestore: 0 });
  });
  it('closeEpisodeTo returns priorState, or restoring when startupDrain', () => {
    const sm = new StateMachine();
    sm.openEpisode('outbox_blocked');
    expect(sm.closeEpisodeTo()).toBe('outbox_blocked');
    expect(sm.episode).toBeNull();
    sm.startupDrain = true;
    sm.openEpisode('live');
    expect(sm.closeEpisodeTo()).toBe('restoring');
  });
  it('recordQueuedAtRestore keeps the max and opens an episode if none', () => {
    const sm = new StateMachine();
    sm.set('live');
    sm.recordQueuedAtRestore(3);
    expect(sm.episode).toEqual({ priorState: 'live', applyDirty: false, queuedAtRestore: 3 });
    sm.recordQueuedAtRestore(1);
    expect(sm.episode?.queuedAtRestore).toBe(3);
    sm.recordQueuedAtRestore(5);
    expect(sm.episode?.queuedAtRestore).toBe(5);
  });
  it('clearApplyDirty', () => {
    const sm = new StateMachine();
    sm.openEpisode('live');
    sm.clearApplyDirty();
    expect(sm.episode?.applyDirty).toBe(false);
  });
});
