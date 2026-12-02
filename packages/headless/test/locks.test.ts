import { describe, it, expect } from 'vitest';
import { Mutex } from '../src/locks.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('Mutex', () => {
  it('serialises two acquirers; waitIdle resolves when free', async () => {
    const m = new Mutex();
    const r1 = await m.acquire();
    let second = false;
    const p2 = m.acquire().then((r) => {
      second = true;
      return r;
    });
    let idle = false;
    const pi = m.waitIdle().then(() => {
      idle = true;
    });
    await tick();
    expect(second).toBe(false);
    expect(m.held).toBe(true);
    r1();
    const r2 = await p2;
    expect(second).toBe(true);
    await tick();
    expect(idle).toBe(false);
    r2();
    await pi;
    expect(idle).toBe(true);
    expect(m.held).toBe(false);
  });
  it('waitIdle resolves immediately when free', async () => {
    await new Mutex().waitIdle();
  });
  it('release is idempotent', async () => {
    const m = new Mutex();
    const r1 = await m.acquire();
    const p2 = m.acquire();
    const p3 = m.acquire();
    let third = false;
    void p3.then(() => {
      third = true;
    });
    r1();
    r1();
    await p2;
    await tick();
    expect(third).toBe(false);
    expect(m.held).toBe(true);
  });
  it('FIFO order of three acquirers', async () => {
    const m = new Mutex();
    const order: number[] = [];
    const r0 = await m.acquire();
    const ps = [1, 2, 3].map((i) =>
      m.acquire().then((r) => {
        order.push(i);
        r();
      })
    );
    r0();
    await Promise.all(ps);
    expect(order).toEqual([1, 2, 3]);
  });
});
