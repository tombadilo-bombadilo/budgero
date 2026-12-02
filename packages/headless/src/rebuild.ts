import { log } from './logging.js';
import type { Mutex } from './locks.js';
import type { StateMachine } from './state.js';
import type { FileChain } from './platform/files.js';
import { writeExitInfo } from './exit-info.js';

export interface RebuildCtx {
  sm: StateMachine;
  applyPhaseLock: Mutex;
  chains: FileChain[];
  coordinator: { halt(reason: string): void };
  dir: string;
  startedAt: number;
}

const running = new WeakMap<StateMachine, Promise<never>>();

// The in-memory DB is rebuilt by exiting with the scheduled code; the restart policy relaunches.
export function rebuild(ctx: RebuildCtx): Promise<never> {
  const existing = running.get(ctx.sm);
  if (existing) return existing;
  const { scheduled } = ctx.sm;
  if (!scheduled) return Promise.reject(new Error('rebuild: no exit scheduled'));
  const p = run(ctx, scheduled.code, scheduled.reason);
  running.set(ctx.sm, p);
  return p;
}

async function run(ctx: RebuildCtx, code: number, reason: string): Promise<never> {
  log('info', 'rebuild start', { code, reason });
  try {
    await ctx.applyPhaseLock.waitIdle();
    log('debug', 'rebuild: apply phase idle');
    ctx.coordinator.halt(reason);
    log('debug', 'rebuild: coordinator halted');
    await Promise.all(ctx.chains.map((c) => c.settled()));
    log('debug', 'rebuild: file chains settled');
  } catch (err) {
    log('error', 'rebuild step failed, exiting anyway', { err, code, reason });
  } finally {
    if (ctx.sm.haltReason !== undefined) {
      // a terminal halt is never turned into a 77: stay alive in halted (status/503), no exit-info
      log('info', 'rebuild cancelled by halt, process stays halted', {
        code,
        reason,
        halt: ctx.sm.haltReason,
      });
    } else {
      // a 76 landing during the waits replaces a 77; fallback because coordinator.halt may clear it
      ({ code, reason } = ctx.sm.scheduled ?? { code, reason });
      writeExitInfo(ctx.dir, { reason, uptime_s: Math.round((Date.now() - ctx.startedAt) / 1000) });
      log('info', 'rebuild exit', { code, reason });
      process.exit(code);
    }
  }
  return new Promise<never>(() => {}); // reached when halted, or when process.exit is stubbed
}
