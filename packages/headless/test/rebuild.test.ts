import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StateMachine } from '../src/state.js';
import { Mutex } from '../src/locks.js';
import { rebuild } from '../src/rebuild.js';
import { writeExitInfo, readExitInfo, clearExitInfo } from '../src/exit-info.js';
import { configureCrashPoints, crashAt } from '../src/crash-points.js';
import { FileChain } from '../src/platform/files.js';

let dir: string;
let exit: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bh-rebuild-'));
  vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
  exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

function makeCtx(code: 75 | 76 | 77 | 78, calls: string[], over: Record<string, unknown> = {}) {
  const sm = new StateMachine();
  sm.scheduleExit(code, 'why');
  const applyPhaseLock = new Mutex();
  const chain = new FileChain(join(dir, 'x.json'));
  vi.spyOn(chain, 'settled').mockImplementation(async () => {
    calls.push('chains');
  });
  return {
    sm,
    applyPhaseLock,
    chains: [chain],
    dir,
    startedAt: Date.now() - 4_000,
    coordinator: {
      halt: (r: string) => {
        calls.push(`halt:${r}`);
      },
    },
    ...over,
  };
}

const writeHooks = (calls: string[]) => ({
  outboxSize: () => 2,
  answerInFlight: async () => {
    calls.push('answer');
  },
  waitLandedDequeues: async (ms: number) => {
    calls.push(`dequeues:${ms}`);
  },
});

describe('rebuild', () => {
  it('order is lock → halt → chains → exit-info → exit', async () => {
    const calls: string[] = [];
    const ctx = makeCtx(77, calls);
    const release = await ctx.applyPhaseLock.acquire();
    exit.mockImplementation(((c: number) => {
      calls.push(`exit-info:${readExitInfo(dir) ? 'yes' : 'no'}`);
      calls.push(`exit:${c}`);
    }) as never);
    void rebuild(ctx);
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual([]);
    calls.push('lock-released');
    release();
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(calls).toEqual(['lock-released', 'halt:why', 'chains', 'exit-info:yes', 'exit:77']);
  });

  it('a second exit requested while a 77 waits the lock is ignored: the first code and reason exit', async () => {
    const ctx = makeCtx(77, []);
    const release = await ctx.applyPhaseLock.acquire();
    void rebuild(ctx);
    expect(ctx.sm.scheduleExit(78, 'retry_bootstrap')).toBe(false);
    release();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(77));
    expect(readExitInfo(dir)?.reason).toBe('why');
  });

  it('a halt landing while chains.settled() is pending ⇒ no exit, no exit-info', async () => {
    const calls: string[] = [];
    const ctx = makeCtx(77, calls);
    let settle!: () => void;
    vi.spyOn(ctx.chains[0], 'settled').mockImplementation(
      () =>
        new Promise<void>((r) => {
          settle = r;
        })
    );
    void rebuild(ctx);
    await vi.waitFor(() => expect(settle).toBeDefined());
    ctx.sm.halt('durable_write_failed');
    settle();
    await new Promise((r) => setTimeout(r, 10));
    expect(exit).not.toHaveBeenCalled();
    expect(readExitInfo(dir)).toBeFalsy();
  });

  it('with write hooks: lock → answer → halt → chains → exit-info (with outbox_size) → exit', async () => {
    const calls: string[] = [];
    const ctx = makeCtx(75, calls, writeHooks(calls));
    exit.mockImplementation(((c: number) => {
      calls.push(`exit-info:${readExitInfo(dir)?.outbox_size}`);
      calls.push(`exit:${c}`);
    }) as never);
    void rebuild(ctx);
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(calls).toEqual(['answer', 'halt:why', 'chains', 'exit-info:2', 'exit:75']);
  });

  it('76 waits waitLandedDequeues before answerInFlight', async () => {
    const calls: string[] = [];
    void rebuild(makeCtx(76, calls, writeHooks(calls)));
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(76));
    expect(calls).toEqual(['dequeues:30000', 'answer', 'halt:why', 'chains']);
  });

  it('a 75 scheduled during the 76 waits wins the exit code and reason', async () => {
    const calls: string[] = [];
    let release!: () => void;
    const ctx = makeCtx(76, calls, {
      ...writeHooks(calls),
      waitLandedDequeues: () =>
        new Promise<void>((r) => {
          release = r;
        }),
    });
    void rebuild(ctx);
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(ctx.sm.scheduleExit(75, 'reordered')).toBe(true);
    release();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(75));
    expect(readExitInfo(dir)?.reason).toBe('reordered');
  });

  it('a never-resolving waitLandedDequeues is bounded at 30 s', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      void rebuild(
        makeCtx(76, calls, {
          ...writeHooks(calls),
          waitLandedDequeues: () => new Promise<void>(() => {}),
        })
      );
      await vi.advanceTimersByTimeAsync(29_999);
      expect(calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(exit).toHaveBeenCalledWith(76);
      expect(calls).toEqual(['answer', 'halt:why', 'chains']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('outboxSize throwing ⇒ outbox_size -1, exit regardless', async () => {
    void rebuild(
      makeCtx(77, [], {
        outboxSize: () => {
          throw new Error('x');
        },
      })
    );
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(77));
    expect(readExitInfo(dir)?.outbox_size).toBe(-1);
  });

  it('exit-info content {code, reason, at, uptime_s}', async () => {
    void rebuild(makeCtx(77, []));
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(77));
    expect(JSON.parse(await readFile(join(dir, 'exit-info'), 'utf8'))).toEqual({
      code: 77,
      reason: 'why',
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      uptime_s: 4,
    });
  });

  it('an exception in coordinator.halt still writes exit-info and exits with the scheduled code', async () => {
    const calls: string[] = [];
    void rebuild(
      makeCtx(77, calls, {
        coordinator: {
          halt: () => {
            throw new Error('boom');
          },
        },
      })
    );
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(77));
    expect(readExitInfo(dir)).toMatchObject({ reason: 'why' });
  });

  it('second rebuild() call does not run the sequence twice', async () => {
    const calls: string[] = [];
    const ctx = makeCtx(77, calls);
    void rebuild(ctx);
    void rebuild(ctx);
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 10));
    expect(exit).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c === 'chains')).toHaveLength(1);
  });

  it('throws when no exit is scheduled', async () => {
    const ctx = makeCtx(77, []);
    ctx.sm.halt('auth_failed');
    await expect(rebuild(ctx)).rejects.toThrow(/no exit scheduled/);
    expect(exit).not.toHaveBeenCalled();
  });

  it('writeExitInfo failure does not prevent process.exit', async () => {
    const calls: string[] = [];
    void rebuild(makeCtx(78, calls, { dir: join(dir, 'missing', 'sub') }));
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(78));
  });
});

describe('exit-info', () => {
  it('write / read / clear', () => {
    expect(readExitInfo(dir)).toBeUndefined();
    const info = { code: 77, reason: 'r', at: '2026-12-01T00:00:00.000Z', uptime_s: 1 };
    writeExitInfo(dir, info);
    expect(readExitInfo(dir)).toEqual(info);
    clearExitInfo(dir);
    clearExitInfo(dir);
    expect(readExitInfo(dir)).toBeUndefined();
  });
  it('writeExitInfo swallows a write failure', () => {
    expect(() =>
      writeExitInfo(join(dir, 'nope'), { code: 1, reason: 'r', at: '', uptime_s: 0 })
    ).not.toThrow();
  });
});

describe('crash-points', () => {
  it('crashAt exits 137 even if exit-info write throws', () => {
    configureCrashPoints({ dir: join(dir, 'nope'), point: 'snapshot_download' });
    crashAt('snapshot_download');
    expect(exit).toHaveBeenCalledWith(137);
  });
});
