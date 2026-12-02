import type { HaltReason } from './exit-codes.js';
import { log, setLogState } from './logging.js';

export type HeadlessState =
  | 'not_configured'
  | 'bootstrapping'
  /** A restore or a scheduled rebuild is under way: the DB may not match the server, reads wait. */
  | 'restoring'
  | 'live'
  | 'halted'
  | 'shutting_down';

export type ExitCode = 77 | 78 | 1 | 143;
export interface Episode {
  priorState: HeadlessState;
  applyDirty: boolean;
}
type Listener = (state: HeadlessState, prev: HeadlessState, reason?: string) => void;

// Pure: no I/O besides logging. Callers do recordHalt / coordinator.halt.
export class StateMachine {
  state: HeadlessState = 'not_configured';

  reason?: string;

  haltReason?: HaltReason;

  episode: Episode | null = null;

  scheduled: { code: ExitCode; reason: string } | null = null;

  private listeners: Listener[] = [];

  onStateChange(listener: Listener): void {
    this.listeners.push(listener);
  }

  set(state: HeadlessState, reason?: string): void {
    const frozen =
      this.state === 'halted' || this.state === 'shutting_down' || this.scheduled !== null;
    if (frozen && state !== 'shutting_down') {
      // no rule leaves restoring once an exit is scheduled; halted/shutting_down are terminal
      log('debug', 'state change ignored', {
        from: this.state,
        to: state,
        reason,
        scheduled: this.scheduled,
      });
      return;
    }
    const prev = this.state;
    this.state = state;
    this.reason = reason;
    setLogState(state);
    log('info', 'state change', { from: prev, to: state, reason });
    for (const l of this.listeners) l(state, prev, reason);
  }

  scheduleExit(code: ExitCode, reason: string): boolean {
    const cur = this.scheduled;
    // halt > any exit; the first scheduled exit wins and nothing replaces it
    const accept = this.state !== 'halted' && this.haltReason === undefined && cur === null;
    if (!accept) {
      log('debug', 'exit request ignored', { code, reason, state: this.state, scheduled: cur });
      return false;
    }
    this.scheduled = { code, reason };
    log('info', 'exit scheduled', { code, reason });
    return true;
  }

  halt(reason: HaltReason): void {
    const cleared = this.scheduled;
    this.scheduled = null; // a terminal halt is never turned into a 77
    if (this.haltReason !== undefined) {
      log('warn', 'second halt ignored, first reason kept', {
        first: this.haltReason,
        second: reason,
      });
      return;
    }
    this.haltReason = reason;
    this.set('halted', reason); // ignored while shutting_down
    log('info', 'halted', { reason, cleared });
  }

  openEpisode(priorState: HeadlessState): void {
    if (this.episode) return;
    this.episode = { priorState, applyDirty: true };
    log('debug', 'episode opened', { priorState });
  }

  clearApplyDirty(): void {
    if (this.episode) this.episode.applyDirty = false;
  }

  closeEpisodeTo(): HeadlessState {
    const to = this.episode?.priorState ?? this.state;
    this.episode = null;
    log('debug', 'episode closed', { to });
    return to;
  }
}
