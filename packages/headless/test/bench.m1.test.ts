import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSpace,
  dumpDb,
  Proxy,
  startServer,
  type BenchServer,
  type BenchSpace,
  type ExitLine,
  type HeadlessHandle,
} from '../bench/index.js';
import { CRASH_POINTS } from '../src/crash-points.js';
import {
  api,
  benchDir,
  blobHeaders,
  databaseState,
  expectSameDump,
  headlessDb,
  historyIds,
  injectMutation,
  rawSpace,
  seeded,
  sleep,
  startHeadless,
  uploadSnapshot,
  waitLive,
  waitUntil,
  type SpaceCreds,
} from './bench.helpers.js';

// the write-path points need a write in flight: bench M2
const READ_POINTS = CRASH_POINTS.filter((p) =>
  ['snapshot_download', 'create_database', 'before_catchup_settled', 'ws_before_apply'].includes(p)
);

// End-to-end checks against a self-host server built from this checkout (bench/README.md):
//   HEADLESS_BENCH=1 pnpm --filter @budgero/headless exec vitest run test/bench.m1.test.ts
// HEADLESS_BENCH_KILLS (default 100) and HEADLESS_BENCH_SEED drive scenario 5; HEADLESS_BENCH_ECHO=1 echoes the workers.
const KILLS = Number(process.env.HEADLESS_BENCH_KILLS ?? 100);
const ALLOWED = [
  'POST /api/v1/auth/local/login',
  'GET /api/v1/profile',
  'GET /api/v1/budget-spaces',
  'HEAD /api/v1/health',
  'GET /api/v1/database/blob',
  'GET /api/v1/database/state',
  'GET /api/v1/version/latest',
  'GET /api/v1/ws/sync',
  'GET /api/v1/exchange-rates',
];
const REQUIRED = ALLOWED.filter((a) => a !== 'GET /api/v1/exchange-rates');

const month = (back: number) => {
  const d = new Date();
  const m = new Date(d.getFullYear(), d.getMonth() - back, 1);
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
};
const codes = (log: ExitLine[]) => log.map((l) => l.code);
const count = <T>(xs: T[], pred: (x: T) => boolean) => xs.filter(pred).length;

describe.skipIf(!process.env.HEADLESS_BENCH).sequential('read bench', () => {
  let server: BenchServer;
  let space: BenchSpace;
  let proxy: Proxy;
  let accountId: number;
  const proxies: Proxy[] = [];
  const handles: HeadlessHandle[] = [];
  const dirs: string[] = [];
  const timings: { name: string; ms: number }[] = [];

  /** Every headless of the run, stopped in afterAll; dirs removed. */
  const track = (h: HeadlessHandle, dir?: string) => {
    handles.push(h);
    if (dir) dirs.push(dir);
    return h;
  };
  const newProxy = async () => {
    const p = await Proxy.start(server.origin, { spreadClientIps: true });
    proxies.push(p);
    return p;
  };
  const headless = async (
    s: SpaceCreds,
    o: Parameters<typeof startHeadless>[2] & { via?: Proxy } = {}
  ) => {
    const dir = o.dir ?? (await benchDir(o.tag ?? 'h'));
    return track(await startHeadless(s, (o.via ?? proxy).url, { ...o, dir }), dir);
  };
  const timed = (name: string, fn: () => Promise<void>, timeoutMs: number) =>
    it(
      name,
      async () => {
        const t0 = Date.now();
        try {
          await fn();
        } finally {
          timings.push({ name, ms: Date.now() - t0 });
        }
      },
      timeoutMs
    );

  /** Peer synced, headless cursor = peer cursor: then dumps can be compared. */
  const expectEqualToPeer = async (h: HeadlessHandle) => {
    await space.peer.waitSynced();
    const want = space.peer.cursor();
    await waitUntil(
      `headless cursor ${want}`,
      async () => (await h.status()).cursor === want,
      30_000
    );
    const db = await headlessDb(h);
    expectSameDump(
      space.peer.dump(),
      dumpDb(db),
      historyIds(space.peer.db as never),
      historyIds(db)
    );
  };
  const peerTx = async (payee: string, outflow = 1000) =>
    (await space.peer.write('transactions.add', {
      budgetId: space.budgetId,
      accountId,
      date: '2026-11-20',
      payee,
      outflow,
    })) as number;

  beforeAll(async () => {
    server = await startServer();
    space = await createSpace(server.url);
    const account = (await space.peer.write('accounts.create', {
      budgetId: space.budgetId,
      name: 'Bench checking',
      type: 'checking',
      currency: 'EUR',
      onBudget: true,
    })) as { ID: number };
    accountId = account.ID;
    await space.peer.write('monthlyBudgets.upsertAssignment', {
      budgetId: space.budgetId,
      month: month(1),
      categoryId: firstCategory(),
      amount: 50_000,
    });
    await peerTx('Seed payee', 4200);
    await space.peer.uploadNow();
    proxy = await newProxy();
  }, 180_000);

  const firstCategory = () =>
    (space.peer.services().categories.getAllCategories(space.budgetId)[0] as { ID: number }).ID;

  afterAll(async () => {
    await Promise.allSettled(handles.map((h) => h.stop()));
    await space?.peer.stop();
    await Promise.allSettled(proxies.map((p) => p.stop()));
    await server?.stop(); // only our own container: a label-wide sweep would stop the other bench file's server when both run
    await Promise.allSettled(dirs.map((d) => rm(d, { recursive: true, force: true })));
    console.log('[bench] timings', JSON.stringify(timings));
  }, 120_000);

  // ------------------------------------------------------------------ main space, one headless
  let main: HeadlessHandle;

  timed(
    '1. peer write visible within 5 s',
    async () => {
      main = await headless(space, { tag: 'main' });
      await waitLive(main);
      const id = await peerTx('Live payee', 500);
      const t0 = Date.now();
      await waitUntil(
        'tx in /v1/transactions',
        async () => {
          const r = await api<{ data: { ID: number }[] }>(main, '/v1/transactions', {
            role: 'read',
          });
          return r.status === 200 && r.body.data.some((t) => t.ID === id);
        },
        5_000,
        50
      );
      expect(Date.now() - t0).toBeLessThan(5_000);
    },
    120_000
  );

  timed(
    '2. restart rebuilds to live',
    async () => {
      await main.stop();
      expect(await main.waitExitCode(1_000)).toBe(143);
      expect((await main.exits()).at(-1)).toMatchObject({ code: 143, reason: 'term' });
      await main.relaunch();
      await waitLive(main);
      await expectEqualToPeer(main);
    },
    120_000
  );

  timed(
    '3. /v1/months equals the peer for 3 months',
    async () => {
      await expectEqualToPeer(main);
      const want = await space.peer.months(3);
      const got = [];
      for (const m of want as { month: string }[]) {
        const r = await api<{ data: unknown; stale: boolean }>(main, `/v1/months/${m.month}`, {
          role: 'read',
        });
        expect(r.status).toBe(200);
        expect(r.body.stale).toBe(false);
        got.push(r.body.data);
      }
      expect(JSON.parse(JSON.stringify(got))).toEqual(JSON.parse(JSON.stringify(want)));
      expect(JSON.stringify(want)).toContain('50000'); // the assignment is in the compared months: not a vacuous match
    },
    60_000
  );

  /** Crash at `point` (137: no relaunch), then a plain relaunch ⇒ live with the peer's dumpDb. */
  const crashThenLive = async (point: string, trigger: () => Promise<void>) => {
    const before = (await main.exits()).length;
    await main.relaunch({ crashAt: point });
    await trigger();
    const crash = await waitUntil(
      `exit 137 at ${point}`,
      async () => (await main.exits()).slice(before).find((l) => l.code === 137),
      60_000
    );
    expect(crash.reason).toBe(`crash_at:${point}`);
    await main.relaunch();
    await waitLive(main);
    await expectEqualToPeer(main);
  };

  describe.sequential('4. every read-path crash point ends live with equal dumpDb', () => {
    it.each(READ_POINTS)(
      '%s',
      async (point) => {
        // a peer write the next start must catch up (no upload: it comes from the log, so ws_before_apply fires too)
        await peerTx(`Crash ${point}`);
        await space.peer.waitSynced();
        await crashThenLive(point, async () => {
          if (point === 'ws_before_apply') await peerTx(`Crash ${point} live`); // in case the start had nothing to catch up
        });
      },
      180_000
    );
  });

  timed(
    '5. random kills (seeded) end live with equal dumpDb',
    async () => {
      const seed = Number(process.env.HEADLESS_BENCH_SEED ?? Date.now() % 2 ** 31);
      console.log(
        `[bench] scenario 5: ${KILLS} kills, seed ${seed} (HEADLESS_BENCH_SEED=${seed} to replay)`
      );
      const rnd = seeded(seed);
      const before = (await main.exits()).length;
      for (let i = 0; i < KILLS; i++) {
        if (rnd() < 0.3) await peerTx(`Kill ${i}`, Math.floor(rnd() * 10_000));
        if (rnd() < 0.1) await space.peer.uploadNow();
        await main.relaunch();
        await sleep(Math.floor(rnd() * 2500));
        await main.kill('SIGKILL');
      }
      const kills = count((await main.exits()).slice(before), (l) => l.code === 137);
      expect(kills).toBeGreaterThanOrEqual(Math.floor(KILLS * 0.9)); // a kill may land after a 77/78 exit
      await main.relaunch();
      await waitLive(main);
      await expectEqualToPeer(main);
    },
    Math.max(180_000, KILLS * 12_000)
  );

  timed(
    '6. peer out-of-band upload ⇒ exit 77 then live',
    async () => {
      await waitLive(main);
      const before = (await main.exits()).length;
      await peerTx('Out of band');
      await space.peer.waitSynced();
      await space.peer.uploadOutOfBand();
      const exit = await waitUntil(
        'exit 77',
        async () => (await main.exits()).slice(before).find((l) => l.code === 77),
        30_000
      );
      expect(exit.reason).toMatch(/out_of_band|blob_newer/);
      await waitLive(main);
      expect(codes((await main.exits()).slice(before))).toEqual([77]);
      await expectEqualToPeer(main);
    },
    120_000
  );

  timed(
    '7. blob 422 with body ⇒ halt bootstrap_failed:download',
    async () => {
      const p = await newProxy();
      p.respondOnce('GET', '/api/v1/database/blob', {
        status: 422,
        body: '{"error":"unprocessable"}',
        headers: { 'content-type': 'application/json' },
      });
      const h = await headless(space, { via: p, tag: 'b422' });
      await h.waitState('halted', 60_000);
      expect((await h.status()).reason).toBe('bootstrap_failed:download');
      expect((await h.haltsLog()).map((l) => l.reason)).toEqual(['bootstrap_failed:download']);
      expect(p.log.some((l) => l.path === '/api/v1/database/blob' && l.status === 422)).toBe(true);
      expect(await h.exits()).toEqual([]); // a halt is no exit
      await h.stop();
    },
    120_000
  );

  timed(
    '8. server unreachable before activation ⇒ bootstrapping retries',
    async () => {
      const p = await newProxy();
      await p.down();
      const h = await headless(space, { via: p, tag: 'down' });
      await h.waitState('bootstrapping', 30_000);
      await waitUntil(
        'two transport retries',
        () => (h.output().match(/transport failure, retrying/g)?.length ?? 0) >= 2 || undefined,
        30_000
      );
      expect((await h.status()).state).toBe('bootstrapping');
      expect(await h.exits()).toEqual([]);
      await p.up();
      await waitLive(h);
      expect(p.log.some((l) => l.path === '/api/v1/version/latest' && l.status === 200)).toBe(true);
      await h.stop();
    },
    120_000
  );

  timed(
    '9. blob 500 ⇒ exit 78 (retry_bootstrap), relaunched',
    async () => {
      const p = await newProxy();
      for (let i = 0; i < 200; i++)
        p.respondOnce('GET', '/api/v1/database/blob', { status: 500, body: 'boom' });
      const h = await headless(space, { via: p, tag: 'b500' });
      await waitUntil(
        'three 78 exits',
        async () => (await h.exits()).length >= 3 || undefined,
        90_000,
        50
      );
      const log = await h.exits();
      expect(codes(log).slice(0, 3)).toEqual([78, 78, 78]);
      expect(log[0]!.reason).toBe('retry_bootstrap');
      await h.stop();
    },
    180_000
  );

  timed(
    '10. WS drop with no newer blob ⇒ no restore',
    async () => {
      await waitLive(main);
      const before = {
        rebuilds: (await main.exits()).length,
        upgrades: proxy.wsUpgrades,
        blobs: count(proxy.log, (l) => l.path === '/api/v1/database/blob'),
        inproc: (await main.status()).restores_inproc_24h,
      };
      const out0 = main.output().length;
      await proxy.down();
      await sleep(500);
      await proxy.up();
      await waitUntil(
        'WS reconnected',
        () => proxy.wsUpgrades > before.upgrades || undefined,
        60_000
      );
      await waitUntil(
        'blob check after the reconnect',
        () => proxy.log.slice(-20).some((l) => l.path === '/api/v1/database/state') || undefined,
        10_000
      );
      await sleep(2_000);
      const st = await main.status();
      expect(st.state).toBe('live');
      expect(st.restores_inproc_24h).toBe(before.inproc);
      expect((await main.exits()).length).toBe(before.rebuilds);
      expect(count(proxy.log, (l) => l.path === '/api/v1/database/blob')).toBe(before.blobs);
      expect(main.output().slice(out0)).not.toMatch(
        /beforeRestore|restore_inproc|catch_up_fallback_snapshot/
      );
      const id = await peerTx('After drop');
      await waitUntil(
        'write after the drop',
        async () => (await api(main, `/v1/transactions/${id}`, { role: 'read' })).status === 200,
        5_000
      );
    },
    120_000
  );

  timed(
    '8b. login answered 429 (server limiter) ⇒ retried, live, no auth_failed (found by bench)',
    async () => {
      const p = await newProxy();
      for (let i = 0; i < 2; i++)
        p.respondOnce('POST', '/api/v1/auth/local/login', {
          status: 429,
          body: '{"message":"too many attempts, please try again later"}',
          headers: { 'content-type': 'application/json' },
        });
      const h = await headless(space, { via: p, tag: 'l429' });
      await waitLive(h);
      expect(count(p.log, (l) => l.path === '/api/v1/auth/local/login' && l.status === 429)).toBe(
        2
      );
      expect(h.output()).toMatch(/login: transport failure, retrying/);
      expect(await h.haltsLog()).toEqual([]);
      await h.stop();
    },
    120_000
  );

  // ------------------------------------------------------------------ injected server-side mutations (throwaway spaces)
  /** A catch-up page whose first version does not move past the cursor: upstream handleCatchUpUnsafe ⇒ in-process restore. */
  const forceRestore = (p: Proxy, spaceId: string, cursor: number) =>
    p.inject(
      {
        type: 'catch_up_response',
        spaceId,
        mutations: [
          { id: `bench-nonmono-${Date.now()}`, version: cursor, op: 'payees.add', args: {} },
        ],
        hasMore: false,
      },
      'toClient'
    );
  const inproc = async (h: HeadlessHandle) => (await h.status()).restores_inproc_24h as number;
  const haltReasons = async (h: HeadlessHandle) => (await h.haltsLog()).map((l) => l.reason);
  const badUpdate = (s: SpaceCreds) => ({
    op: 'transactions.updateColumn',
    args: { id: 999_999, columnName: 'Memo', newValue: 'bench', budgetId: s.budgetId },
  });
  type Quarantined = {
    key: string;
    version: number | null;
    op: string | null;
    error: { name: string; message: string };
    acked: boolean;
    covered: boolean;
  };
  const quarantined = async (h: HeadlessHandle) => (await h.status()).quarantined as Quarantined[];

  let s2: SpaceCreds;
  let p2: Proxy;
  let h2: HeadlessHandle;
  let bad2: { id: string; version: number };

  timed(
    '11. remote apply throw (updateColumn on a deleted row, injected while down) ⇒ in-process restore, retry, quarantine, one exit 77, live with key skipped',
    async () => {
      s2 = await rawSpace(server.url);
      p2 = await newProxy();
      h2 = await headless(s2, { via: p2, tag: 's2' });
      await waitLive(h2);
      // a good mutation (v1) and a snapshot bound at it: scenario 13 restores this history entry (a bound-0
      // entry is republished unbound by the server, which is a halt, not "uncovered")
      const good = await injectMutation(server.url, s2, {
        op: 'payees.add',
        args: { budgetId: s2.budgetId, name: 'Good' },
      });
      await waitUntil(
        'good mutation applied',
        async () => (await h2.status()).cursor === good.version
      );
      const snap = await h2.debugDb();
      await h2.stop();
      await uploadSnapshot(server.url, s2, snap, {
        version: (await databaseState(server.url, s2.token, s2.spaceId)).version,
        mutationVersion: good.version,
      });
      bad2 = await injectMutation(server.url, s2, badUpdate(s2));
      expect(bad2.version).toBe(good.version + 1);
      const before = (await h2.exits()).length;
      await h2.relaunch();
      await waitLive(h2, 90_000);
      const log = (await h2.exits()).slice(before);
      expect(codes(log)).toEqual([77]);
      expect(log[0]!.reason).toBe('quarantine');
      const q = await quarantined(h2);
      expect(q).toHaveLength(1);
      expect(q[0]).toMatchObject({
        key: bad2.id,
        version: bad2.version,
        op: 'transactions.updateColumn',
        acked: false,
        covered: false,
      });
      expect(q[0]!.error.message).toMatch(/\S/);
      const halts = await haltReasons(h2);
      expect(count(halts, (r) => r === 'quarantine')).toBe(1);
      expect(count(halts, (r) => r === 'restore_inproc')).toBe(1); // first failure ⇒ restore, second ⇒ quarantine
      expect((await h2.status()).cursor).toBe(bad2.version); // skipped: the cursor is past it
    },
    180_000
  );

  timed(
    '12. restart and forced in-process restore ⇒ no new quarantine entry',
    async () => {
      const q0 = await quarantined(h2);
      const before = (await h2.exits()).length;
      await h2.stop();
      await h2.relaunch();
      await waitLive(h2);
      expect(await quarantined(h2)).toEqual(q0);
      const halts0 = await haltReasons(h2);
      const n0 = await inproc(h2);
      forceRestore(p2, s2.spaceId, (await h2.status()).cursor as number);
      await waitUntil(
        'in-process restore counted',
        async () => (await inproc(h2)) === n0 + 1,
        30_000
      );
      await waitLive(h2);
      await sleep(1_000);
      expect((await h2.status()).state).toBe('live');
      expect(await quarantined(h2)).toEqual(q0); // same key, same `at`: the replay skipped it
      expect(codes((await h2.exits()).slice(before))).toEqual([143]); // the restart only: no 77
      expect((await haltReasons(h2)).slice(halts0.length)).toEqual(['restore_inproc']);
    },
    120_000
  );

  timed(
    '14. retry ⇒ exit 77, replay, re-quarantine',
    async () => {
      const before = (await h2.exits()).length;
      const r = await api(h2, `/v1/admin/quarantine/${encodeURIComponent(bad2.id)}/retry`, {
        method: 'POST',
      });
      expect(r.status).toBe(200);
      await waitUntil(
        'two 77',
        async () => count((await h2.exits()).slice(before), (l) => l.code === 77) >= 2 || undefined,
        90_000
      );
      await waitLive(h2, 90_000);
      const log = (await h2.exits()).slice(before);
      expect(log.map((l) => `${l.code}:${l.reason}`)).toEqual([
        '77:quarantine_retry',
        '77:quarantine',
      ]);
      const q = await quarantined(h2);
      expect(q).toHaveLength(1);
      expect(q[0]).toMatchObject({ key: bad2.id, acked: false, covered: false });
    },
    180_000
  );

  timed(
    '13. peer snapshot bound past it ⇒ covered on next start; older history restore ⇒ uncovered',
    async () => {
      // a peer upload of the current state, bound at the head (past the quarantined version)
      const st = await databaseState(server.url, s2.token, s2.spaceId);
      expect(st.mutation_version).toBe(bad2.version);
      await uploadSnapshot(server.url, s2, await h2.debugDb(), {
        version: st.version,
        mutationVersion: bad2.version,
      });
      expect((await blobHeaders(server.url, s2.token, s2.spaceId)).get('x-mutation-version')).toBe(
        String(bad2.version)
      );
      await h2.stop();
      await h2.relaunch();
      await waitLive(h2);
      expect((await quarantined(h2))[0]).toMatchObject({ key: bad2.id, covered: true });
      // the server's history restore republishes the first snapshot (bound 0): the entry is uncovered again
      const hist = (await (
        await fetch(`${server.url}/database/blob/history?space_id=${s2.spaceId}`, {
          headers: { Authorization: `Bearer ${s2.token}`, Origin: 'http://bench.local' },
        })
      ).json()) as {
        entries: { id: number; mutation_version: number; restorable: boolean }[];
      };
      const older = hist.entries.find(
        (e) => e.mutation_version > 0 && e.mutation_version < bad2.version && e.restorable
      );
      expect(older, JSON.stringify(hist)).toBeDefined();
      const before = (await h2.exits()).length;
      const res = await fetch(
        `${server.url}/database/blob/history/${older!.id}/restore?space_id=${s2.spaceId}&mode=replay`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${s2.token}`,
            Origin: 'http://bench.local',
            'Content-Type': 'application/json',
          },
          body: '{}',
        }
      );
      expect(res.status, await res.clone().text()).toBe(200);
      await waitUntil(
        'exit 77 (out-of-band restore)',
        async () => (await h2.exits()).slice(before).some((l) => l.code === 77) || undefined,
        30_000
      );
      await waitLive(h2, 90_000);
      expect((await quarantined(h2))[0]).toMatchObject({ key: bad2.id, covered: false });
      expect(await quarantined(h2)).toHaveLength(1);
      await h2.stop();
    },
    180_000
  );

  timed(
    '15. corrupted encryptedPayload quarantine is skipped before decode at next start',
    async () => {
      const s3 = await rawSpace(server.url);
      const p3 = await newProxy();
      const h3 = await headless(s3, { via: p3, tag: 's3' });
      await waitLive(h3);
      await h3.stop();
      const bad = await injectMutation(server.url, s3, {
        encryptedPayload: Buffer.from(
          Array.from({ length: 96 }, (_, i) => (i * 37) & 255)
        ).toString('base64'),
      });
      const before = (await h3.exits()).length;
      await h3.relaunch();
      await waitLive(h3, 90_000);
      expect(codes((await h3.exits()).slice(before))).toEqual([77]);
      expect(await quarantined(h3)).toEqual([
        expect.objectContaining({
          key: bad.id,
          version: bad.version,
          acked: false,
        }),
      ]);
      const halts = await haltReasons(h3);
      expect(count(halts, (r) => r === 'quarantine')).toBe(1);
      expect(h3.output()).toMatch(/Failed to apply catch-up mutation/);
      // next start: skipped before decode — no apply failure, no restore, no new quarantine
      const out0 = h3.output().length;
      await h3.stop();
      await h3.relaunch();
      await waitLive(h3);
      await sleep(500);
      expect(h3.output().slice(out0)).not.toMatch(/Failed to apply catch-up mutation/);
      expect(await haltReasons(h3)).toEqual(halts);
      expect((await h3.status()).cursor).toBe(bad.version);
      await h3.stop();
    },
    180_000
  );

  timed(
    '16. blob without X-Mutation-Version on an empty log ⇒ live with cursor 0',
    async () => {
      const s4 = await rawSpace(server.url);
      expect((await databaseState(server.url, s4.token, s4.spaceId)).mutation_version).toBe(0);
      expect((await blobHeaders(server.url, s4.token, s4.spaceId)).get('x-mutation-version')).toBe(
        '0'
      ); // the server binds it: the strip is what is tested
      const p4 = await newProxy();
      p4.stripHeader('/api/v1/database/blob', 'x-mutation-version');
      const h4 = await headless(s4, { via: p4, tag: 's4' });
      await waitLive(h4);
      expect((await h4.status()).cursor).toBe(0);
      expect(await h4.haltsLog()).toEqual([]);
      await h4.stop();
    },
    120_000
  );

  timed(
    '17. 51 forced in-process restores ⇒ halt restore_loop',
    async () => {
      const p = await newProxy();
      const h = await headless(space, { via: p, tag: 'loop' });
      await waitLive(h);
      for (let i = 1; i <= 51; i++) {
        forceRestore(p, space.spaceId, (await h.status()).cursor as number);
        await waitUntil(
          `restore ${i} counted`,
          async () => (await inproc(h)) >= i || undefined,
          30_000,
          50
        );
        if (i < 51) await waitLive(h, 30_000);
      }
      await h.waitState('halted', 30_000);
      expect((await h.status()).reason).toBe('restore_loop');
      const halts = await haltReasons(h);
      expect(count(halts, (r) => r === 'restore_inproc')).toBe(51);
      expect(halts.at(-1)).toBe('restore_loop');
      expect(await h.exits()).toEqual([]);
      await h.stop();
    },
    600_000
  );

  timed(
    '18. unknown op code ⇒ halt unknown_op',
    async () => {
      const s5 = await rawSpace(server.url);
      const p5 = await newProxy();
      const h5 = await headless(s5, { via: p5, tag: 's5' });
      await waitLive(h5);
      await h5.stop();
      await injectMutation(server.url, s5, { op: 'nope.nope', args: {} });
      await h5.relaunch();
      await h5.waitState('halted', 60_000);
      expect((await h5.status()).reason).toBe('unknown_op');
      expect(await haltReasons(h5)).toEqual(['unknown_op']);
      await h5.stop();
    },
    120_000
  );

  timed(
    '19. WS URL has protocol and client_session and Origin equals BUDGERO_ORIGIN',
    async () => {
      const ups = proxies
        .flatMap((p) => p.log)
        .filter((l) => l.path === '/api/v1/ws/sync' && l.status === 101);
      expect(ups.length).toBeGreaterThan(0);
      for (const u of ups) {
        const q = new URLSearchParams(u.query);
        expect(q.get('protocol')).toBe(
          String((await import('@budgero/runtime')).SYNC_PROTOCOL_VERSION)
        );
        expect(q.get('client_session')).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
        );
        expect(q.get('space_id')).toMatch(/\S/);
        expect(q.get('token')).toMatch(/\S/);
        expect(u.origin).toBe('http://bench.local'); // runHeadless sets BUDGERO_ORIGIN=BENCH_ORIGIN
      }
    },
    30_000
  );

  timed(
    '21. state stays restoring between the quarantine and the exit',
    async () => {
      const s6 = await rawSpace(server.url);
      const p6 = await newProxy();
      const h6 = await headless(s6, { via: p6, tag: 's6' });
      await waitLive(h6);
      await h6.stop();
      await injectMutation(server.url, s6, badUpdate(s6));
      await h6.relaunch();
      await waitLive(h6, 90_000);
      expect(codes(await h6.exits()).slice(-1)).toEqual([77]);
      // every transition is logged by the worker: from the quarantine to the rebuild exit, none leaves restoring
      const lines = h6
        .output()
        .split('\n')
        .flatMap((l) => {
          try {
            return [JSON.parse(l) as { msg?: string; to?: string; reason?: string }];
          } catch {
            return [];
          }
        });
      const qi = lines.findIndex((l) => l.msg === 'state change' && l.reason === 'quarantine');
      const xi = lines.findIndex((l, i) => i > qi && l.msg === 'rebuild exit');
      expect(qi, 'no quarantine state change in the worker log').toBeGreaterThanOrEqual(0);
      expect(xi).toBeGreaterThan(qi);
      const between = lines
        .slice(qi, xi)
        .filter((l) => l.msg === 'state change')
        .map((l) => l.to);
      expect(between).toEqual(between.map(() => 'restoring'));
      await h6.stop();
    },
    180_000
  );

  timed(
    '22. catch-up-unsafe restore served an unbound blob ⇒ halt before cursor reseed',
    async () => {
      const p = await newProxy();
      const h = await headless(space, { via: p, tag: 'unb' });
      await waitLive(h);
      const cursor = (await h.status()).cursor as number;
      expect(cursor).toBeGreaterThan(0);
      p.stripHeader('/api/v1/database/blob', 'x-mutation-version', { times: 1 });
      const blobs0 = count(p.log, (l) => l.path === '/api/v1/database/blob');
      forceRestore(p, space.spaceId, cursor);
      await h.waitState('halted', 30_000);
      expect((await h.status()).reason).toBe('bootstrap_failed:unbound_blob');
      expect(count(p.log, (l) => l.path === '/api/v1/database/blob')).toBe(blobs0 + 1); // the restore's download, stripped
      expect(await haltReasons(h)).toContain('bootstrap_failed:unbound_blob');
      expect((await h.status()).cursor).toBe(cursor);
      await h.stop();
    },
    120_000
  );

  timed(
    '23. proxy saw only allowlisted calls, each required one at least once',
    async () => {
      for (const p of proxies) expect(p.onlyAllowed(ALLOWED)).toEqual([]);
      const seen = new Set(
        proxies.flatMap((p) =>
          p.log.filter((l) => l.status < 400).map((l) => `${l.method} ${l.path}`)
        )
      );
      expect(REQUIRED.filter((r) => !seen.has(r))).toEqual([]);
    },
    30_000
  );

  describe.sequential('25/26. access_denied', () => {
    it('25. wrong spaceId ⇒ halt access_denied, never 78', async () => {
      const h = await headless(space, { config: { spaceId: randomUUID() } });
      await h.waitState('halted', 60_000);
      expect(await api(h, '/v1/status')).toMatchObject({
        status: 200,
        body: { state: 'halted', reason: 'access_denied' },
      });
      expect(await haltReasons(h)).toContain('access_denied');
      expect(codes(await h.exits())).not.toContain(78);
      await h.stop();
    }, 120_000);

    it.each(['member_removed', 'blocked'])(
      '26. WS close %s ⇒ halt access_denied, no exit',
      async (reason) => {
        const p = await newProxy();
        const h = await headless(space, { via: p });
        await waitLive(h);
        const rebuilds = (await h.exits()).length;
        p.closeClient(4000, reason);
        await h.waitState('halted', 30_000);
        expect(await api(h, '/v1/status')).toMatchObject({
          status: 200,
          body: { state: 'halted', reason: 'access_denied' },
        });
        expect(await haltReasons(h)).toContain('access_denied');
        expect((await h.exits()).length).toBe(rebuilds); // halted in place, the worker did not exit
        await h.stop();
      },
      120_000
    );
  });
});
