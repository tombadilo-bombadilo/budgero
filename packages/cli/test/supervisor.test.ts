import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRunToken } from '../src/profile.js';
import { openSession } from '../src/session.js';
import { Supervisor } from '../src/supervisor.js';
import { FAKE_WORKER, makeProfile, tempHome } from './helpers.js';

describe('worker supervision', () => {
  let env: ReturnType<typeof tempHome>;
  let dir: string;
  beforeEach(() => {
    env = tempHome();
    dir = makeProfile().dir;
  });
  afterEach(() => env.cleanup());

  const sup = (events: string[] = []) =>
    new Supervisor({
      dir,
      workerPath: FAKE_WORKER,
      token: readRunToken(dir)!,
      backoffMs: { initial: 50, max: 200 },
      onEvent: (m) => events.push(m),
    });

  it('restarts after exit 75 and 78, then waits for live', async () => {
    writeFileSync(join(dir, 'fake.json'), JSON.stringify({ exitCodes: [75, 78], bootMs: 300 }));
    const events: string[] = [];
    const s = sup(events);
    s.start();
    const st = await s.waitReady({ timeoutMs: 10_000 });
    expect(st.state).toBe('live');
    expect(s.restarts).toBe(2);
    expect(events[0]).toMatch(/worker exited 75, restarting/);
    expect(readFileSync(join(dir, 'fake-starts'), 'utf8').trim().split('\n')).toHaveLength(3);
    // worker stdout went to the log file, not ours
    expect(readFileSync(join(dir, 'worker.log'), 'utf8')).toMatch(/"msg":"listening"/);
    await s.stop();
    expect(s.pid).toBeUndefined();
  });

  it('stops for good on exit 1 and reports the logged error', async () => {
    writeFileSync(join(dir, 'fake.json'), JSON.stringify({ exitCodes: [1] }));
    const s = sup();
    s.start();
    await expect(s.waitReady({ timeoutMs: 5000 })).rejects.toThrow(/exit 1.*exiting 1|exit 1/);
    expect(s.restarts).toBe(0);
  });

  it('a one-off command borrows the worker of a running serve', async () => {
    const owner = await openSession('default', { persistent: true, kind: 'serve' });
    try {
      const borrowed = await openSession('default');
      expect(borrowed.supervisor).toBeUndefined();
      expect((await borrowed.client.status()).state).toBe('live');
      await borrowed.close();
      // still running for the owner
      expect((await owner.client.status()).state).toBe('live');
      await expect(openSession('default', { persistent: true, kind: 'serve' })).rejects.toThrow(
        /already running/
      );
    } finally {
      await owner.close();
    }
    expect(readFileSync(join(dir, 'fake-starts'), 'utf8').trim().split('\n')).toHaveLength(1);
  });
});
