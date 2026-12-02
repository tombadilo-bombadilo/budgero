import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BENCH_TOKENS,
  createSpace,
  Proxy,
  runHeadless,
  startServer,
  type BenchServer,
  type BenchSpace,
  type HeadlessHandle,
} from '../bench/index.js';

// Real server in Docker: HEADLESS_BENCH=1 pnpm --filter @budgero/headless test bench.integration
describe.skipIf(!process.env.HEADLESS_BENCH)('bench integration', () => {
  let server: BenchServer | undefined;
  let space: BenchSpace | undefined;
  let proxy: Proxy | undefined;
  let headless: HeadlessHandle | undefined;
  let dir: string | undefined;

  afterAll(async () => {
    await headless?.stop();
    await space?.peer.stop();
    await proxy?.stop();
    await server?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('a peer write reaches a headless that boots to live through the proxy', async () => {
    server = await startServer();
    space = await createSpace(server.url);
    const { peer, budgetId } = space;
    const account = (await peer.write('accounts.create', {
      budgetId,
      name: 'Bench checking',
      type: 'checking',
      currency: 'EUR',
      onBudget: true,
    })) as { ID: number };
    const txId = await peer.write('transactions.add', {
      budgetId,
      accountId: account.ID,
      date: '2026-11-20',
      payee: 'Bench payee',
      outflow: 12340,
    });
    await peer.uploadNow();

    proxy = await Proxy.start(server.origin);
    dir = await mkdtemp(join(tmpdir(), 'hl-bench-'));
    headless = await runHeadless({
      dir,
      config: { url: proxy.url, user: space.user, spaceId: space.spaceId, budgetId },
      secrets: { password: space.password, spaceKeyB64: space.spaceKeyB64, tokens: BENCH_TOKENS },
      bench: true,
      echo: process.env.HEADLESS_BENCH_ECHO === '1',
    });
    try {
      await headless.waitState('live', 60_000);
    } catch (e) {
      throw new Error(
        `${(e as Error).message}\n--- headless output ---\n${headless.output().slice(-6000)}`
      );
    }
    const res = await fetch(`http://127.0.0.1:${headless.port}/v1/transactions`, {
      headers: { authorization: `Bearer ${headless.token('read')}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { ID: number; Payee: string }[];
      stale: boolean;
    };
    expect(body.stale).toBe(false);
    expect(body.data).toContainEqual(expect.objectContaining({ ID: txId, Payee: 'Bench payee' }));
    // a live peer write arrives over the WebSocket (no new snapshot) within 5 s
    const liveTx = await peer.write('transactions.add', {
      budgetId,
      accountId: account.ID,
      date: '2026-11-21',
      payee: 'Live payee',
      outflow: 500,
    });
    const deadline = Date.now() + 5_000;
    for (;;) {
      const r = await fetch(`http://127.0.0.1:${headless.port}/v1/transactions/${liveTx}`, {
        headers: { authorization: `Bearer ${headless.token('read')}` },
      });
      if (r.status === 200) break;
      if (Date.now() > deadline)
        throw new Error(`live write not visible in 5 s (last ${r.status})`);
      await new Promise((ok) => setTimeout(ok, 100));
    }
    await peer.waitSynced();
    expect((await headless.status()).cursor).toBe(peer.cursor());
    expect((await headless.debugDb()).subarray(0, 15)).toEqual(
      new TextEncoder().encode('SQLite format 3')
    );
    // the headless only made allowlisted calls
    expect(
      proxy.onlyAllowed([
        'POST /api/v1/auth/local/login',
        'GET /api/v1/profile',
        'GET /api/v1/budget-spaces',
        'HEAD /api/v1/health',
        'GET /api/v1/database/blob',
        'GET /api/v1/database/state',
        'GET /api/v1/version/latest',
        'GET /api/v1/ws/sync',
        'GET /api/v1/exchange-rates',
      ])
    ).toEqual([]);
    expect(proxy.wsUpgrades).toBeGreaterThanOrEqual(1);
    if (process.env.HEADLESS_BENCH_ECHO !== '1') return;
    console.log(
      '[bench] proxy log',
      JSON.stringify(proxy.log.map(({ method, path, status }) => `${method} ${path} ${status}`))
    );
    console.log(
      `[bench] headless output (tail)\n${headless.output().split('\n').slice(-25).join('\n')}`
    );
  }, 180_000);
});
