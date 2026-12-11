import { randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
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
import { installFetchBaseUrl } from '../src/platform/http.js';
import type { LedgerRecord } from '../src/platform/ledger.js';
import type { WriteAnswer } from '../src/writes/ledger-rules.js';
import {
  api,
  benchDir,
  expectSameDump,
  headlessDb,
  historyIds,
  injectMutation,
  rawSpace,
  serverLog,
  sleep,
  snapshotDb,
  startHeadless,
  waitLive,
  waitUntil,
  type SpaceCreds,
} from './bench.helpers.js';

// Milestone 2 (writes), against a self-host server image (HEADLESS_BENCH_IMAGE, see bench/README.md):
//   HEADLESS_BENCH=1 pnpm --filter @budgero/headless exec vitest run test/bench.m2.test.ts
// HEADLESS_BENCH_ECHO=1 echoes the workers.
// HEADLESS_BENCH_JWT=1 also runs scenario 24 (the server's TTL is whole hours: about 1 h of wall time).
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
  'GET /api/v1/push/queue',
  /^PUT \/api\/v1\/push\/queue\/[^/]+$/,
];
const WRITE_POINTS = [
  'after_ledger_intent',
  'after_ledger_queued_before_rename',
  'after_outbox_add_before_send',
  'after_send_before_ack',
  'in_dequeuing_save',
] as const;
const DATE = '2026-11-21';

type Frame = { type?: string; id?: string; mutationId?: string; hash?: string };
const frameId = (f: unknown) => String((f as Frame).id ?? (f as Frame).mutationId ?? '');
const ackId = (f: unknown) =>
  String((f as Frame).mutationId ?? (f as Frame).hash ?? (f as Frame).id ?? '');
/** An own `mutation` frame on its way to the server. */
const hdlOut = (f: unknown, dir: string) =>
  dir === 'out' && (f as Frame).type === 'mutation' && frameId(f).startsWith('hdl_');
/** The server's ack of an own mutation. */
const hdlAck = (f: unknown, dir: string) =>
  dir === 'in' && (f as Frame).type === 'mutation_ack' && ackId(f).startsWith('hdl_');
const newKey = () => `bench-${randomBytes(10).toString('hex')}`;
const codes = (log: ExitLine[]) => log.map((l) => l.code);
const count = <T>(xs: T[], pred: (x: T) => boolean) => xs.filter(pred).length;
const txId = (r: unknown) =>
  typeof r === 'number'
    ? r
    : Number((r as { ID?: number; id?: number })?.ID ?? (r as { id?: number })?.id);

describe.skipIf(!process.env.HEADLESS_BENCH).sequential('milestone 2 bench (writes)', () => {
  let server: BenchServer;
  let space: BenchSpace;
  let accountId: number;
  let account2: number;
  let usdAccount: number;
  const proxies: Proxy[] = [];
  const handles: HeadlessHandle[] = [];
  const dirOf = new Map<HeadlessHandle, string>();
  const timings: { name: string; ms: number }[] = [];

  const newProxy = async () => {
    const p = await Proxy.start(server.origin, { spreadClientIps: true });
    proxies.push(p);
    return p;
  };
  /** A write-mode headless (readOnly false) through its own proxy. */
  const writer = async (s: SpaceCreds, o: Parameters<typeof startHeadless>[2] & { via: Proxy }) => {
    const dir = o.dir ?? (await benchDir(o.tag ?? 'w'));
    const h = await startHeadless(s, o.via.url, {
      ...o,
      dir,
      config: { readOnly: false, ...o.config },
    });
    handles.push(h);
    dirOf.set(h, dir);
    return h;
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

  const gateRetries: number[] = [];
  /**
   * A write as a client does it: a 503 not_ready/pending is the gate closed for a moment (e.g. the
   * receive chain still finishing the previous ack), retried for up to 5 s; `once` sends exactly one request.
   */
  const write = async (
    h: HeadlessHandle,
    method: string,
    path: string,
    body: unknown,
    key = newKey(),
    o: { once?: boolean } = {}
  ) => {
    const end = Date.now() + 5_000;
    for (let n = 0; ; n++) {
      const r = await api<WriteAnswer>(h, path, {
        method,
        role: 'write',
        body,
        idempotencyKey: key,
        timeoutMs: 45_000,
      });
      const err = (r.body as unknown as { error?: string } | undefined)?.error;
      if (
        o.once ||
        r.status !== 503 ||
        (err !== 'not_ready' && err !== 'pending') ||
        Date.now() > end
      ) {
        if (n > 0) gateRetries.push(n);
        return r;
      }
      await sleep(50);
    }
  };
  const tx = (payee: string, outflow = 1000, account = accountId, date = DATE) => ({
    accountId: account,
    date,
    payee,
    outflow,
  });
  const ledger = async (h: HeadlessHandle) =>
    (
      JSON.parse(await readFile(join(dirOf.get(h)!, 'ledger.json'), 'utf8')) as {
        records: LedgerRecord[];
      }
    ).records;
  const record = async (h: HeadlessHandle, key: string) =>
    (await ledger(h)).find((r) => r.key === key)!;
  const head = async (s: SpaceCreds) => (await serverLog(server.url, s)).at(-1)?.version ?? 0;
  const grownSince = async (s: SpaceCreds, pre: number) =>
    (await serverLog(server.url, s)).filter((e) => e.version > pre);
  const waitExit = (h: HeadlessHandle, code: number, from: number, timeoutMs = 60_000) =>
    waitUntil(
      `exit ${code}`,
      async () => (await h.exits()).slice(from).find((l) => l.code === code),
      timeoutMs
    );
  const logLen = async (h: HeadlessHandle) => (await h.exits()).length;
  const haltReasons = async (h: HeadlessHandle) => (await h.haltsLog()).map((l) => l.reason);
  const inproc = async (h: HeadlessHandle) => (await h.status()).restores_inproc_24h as number;
  type Quarantined = {
    key: string;
    version: number | null;
    op: string | null;
    acked: boolean;
    covered: boolean;
    tainted: boolean;
  };
  const quarantined = async (h: HeadlessHandle) => (await h.status()).quarantined as Quarantined[];
  const badUpdate = (s: SpaceCreds) => ({
    op: 'transactions.updateColumn',
    args: { id: 999_999, columnName: 'Memo', newValue: 'bench', budgetId: s.budgetId },
  });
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
      date: DATE,
      payee,
      outflow,
    })) as number;
  const firstCategory = () =>
    (space.peer.services().categories.getAllCategories(space.budgetId)[0] as { ID: number }).ID;
  /** Polls /v1/status every 20 ms until stop(). */
  const observe = (h: HeadlessHandle) => {
    const obs: { state: string; reason: string | null; outbox: number; q: Quarantined[] }[] = [];
    let on = true;
    const loop = (async () => {
      while (on) {
        try {
          const st = await h.status();
          obs.push({
            state: st.state,
            reason: st.reason,
            outbox: st.outbox_size as number,
            q: (st.quarantined as Quarantined[]) ?? [],
          });
        } catch {
          /* between workers */
        }
        await sleep(20);
      }
    })();
    return {
      obs,
      stop: async () => {
        on = false;
        await loop;
      },
    };
  };

  beforeAll(async () => {
    server = await startServer();
    installFetchBaseUrl(server.url); // the peer's core FX fetch is relative, as in the worker
    space = await createSpace(server.url);
    const acct = async (name: string, currency: string) =>
      (
        (await space.peer.write('accounts.create', {
          budgetId: space.budgetId,
          name,
          type: 'checking',
          currency,
          onBudget: true,
        })) as { ID: number }
      ).ID;
    accountId = await acct('Bench checking', 'EUR');
    account2 = await acct('Bench savings', 'EUR');
    usdAccount = await acct('Bench USD', 'USD');
    await peerTx('Seed payee', 4200);
    await space.peer.uploadNow();
  }, 180_000);

  afterAll(async () => {
    await Promise.allSettled(handles.map((h) => h.stop()));
    await space?.peer.stop();
    await Promise.allSettled(proxies.map((p) => p.stop()));
    await server?.stop(); // only our own container: a label-wide sweep would stop the other bench file's server when both run
    await Promise.allSettled(
      [...dirOf.values()].map((d) => rm(d, { recursive: true, force: true }))
    );
    console.log(
      '[bench m2] timings',
      JSON.stringify(timings),
      'gate retries',
      JSON.stringify(gateRetries)
    );
  }, 120_000);

  // ------------------------------------------------------------------ main writer (scenarios 1-3)
  let main: HeadlessHandle;

  timed(
    '1. REST ops appear at the peer and in its next snapshot',
    async () => {
      main = await writer(space, { via: await newProxy(), tag: 'main' });
      await waitLive(main);
      const r = await write(main, 'POST', '/v1/transactions', tx('REST payee 1', 1234));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const id = txId(r.body.results![0]);
      expect(id).toBeGreaterThan(0);
      const patched = await write(main, 'PATCH', `/v1/transactions/${id}`, { memo: 'REST memo' });
      expect(patched.status, JSON.stringify(patched.body)).toBe(200);
      const row = (db: { transactions: { getTransactionByID(id: number): unknown } }) => {
        try {
          return db.transactions.getTransactionByID(id) as {
            Payee?: string;
            Memo?: string;
            OutflowConverted?: number;
          };
        } catch {
          return undefined;
        }
      };
      await waitUntil(
        'peer has the REST tx',
        async () => {
          await space.peer.waitSynced();
          return row(space.peer.services())?.Memo === 'REST memo' || undefined;
        },
        10_000
      );
      expect(row(space.peer.services())).toMatchObject({
        Payee: 'REST payee 1',
        Memo: 'REST memo',
        OutflowConverted: 1234,
      });
      await space.peer.uploadNow();
      const { servicesFor } = await import('../src/platform/services.js');
      expect(row(servicesFor(await snapshotDb(server.url, space)))).toMatchObject({
        Payee: 'REST payee 1',
        Memo: 'REST memo',
      });
      await expectEqualToPeer(main);
    },
    120_000
  );

  describe.sequential(
    '2. each write crash point then retry with the same key ⇒ log grew by exactly k, decrypted {op,args} equal the ledger entries',
    () => {
      it.each([...WRITE_POINTS])(
        '%s',
        async (point) => {
          await waitLive(main);
          const pre = await head(space);
          await main.relaunch({ crashAt: point });
          await waitLive(main);
          const before = await logLen(main);
          const key = newKey();
          const body = tx(`Crash ${point}`, 777);
          await write(main, 'POST', '/v1/transactions', body, key).catch(() => undefined); // the worker dies under it
          const crash = await waitExit(main, 137, before);
          expect(crash.reason).toBe(`crash_at:${point}`);
          await main.relaunch();
          await waitLive(main, 90_000);
          const r = await write(main, 'POST', '/v1/transactions', body, key);
          expect(r.status, JSON.stringify(r.body)).toBe(200);
          const grown = await grownSince(space, pre);
          const rec = await record(main, key);
          expect(rec.ops.map((o) => o.state)).toEqual(['acked']);
          expect(grown.map((e) => e.id)).toEqual(rec.ops.map((o) => o.opId)); // k = 1, nothing else wrote meanwhile
          expect(grown.map((e) => ({ op: e.op, args: e.args }))).toEqual(
            rec.ops.map((o) => ({ op: o.entry!.op, args: o.entry!.args }))
          );
        },
        180_000
      );
    }
  );

  timed(
    '3. same key twice concurrently ⇒ one mutation in the log',
    async () => {
      await waitLive(main);
      const pre = await head(space);
      const key = newKey();
      const body = tx('Concurrent', 111);
      const [a, b] = await Promise.all([
        write(main, 'POST', '/v1/transactions', body, key),
        write(main, 'POST', '/v1/transactions', body, key),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(a.body.mutationIds).toEqual(b.body.mutationIds);
      expect(a.body.results).toEqual(b.body.results);
      expect((await grownSince(space, pre)).map((e) => e.id)).toEqual(a.body.mutationIds);
      await main.stop(); // the scenarios below each run their own writer
    },
    120_000
  );

  // ------------------------------------------------------------------ ordering
  timed(
    '4. proxy holds the headless frame until a peer mutation is acked ⇒ 200 reordered, exit 75, dumpDb equal after, retry ⇒ reordered with id null',
    async () => {
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'hold' });
      await waitLive(h);
      let held = false;
      p.holdFrames((f, d) => (hdlOut(f, d) ? (held = true) : false));
      const key = newKey();
      const body = tx('Held', 222);
      const req = write(h, 'POST', '/v1/transactions', body, key);
      await waitUntil('own frame held', () => held || undefined, 10_000);
      await peerTx('Interleaved peer');
      await space.peer.waitSynced();
      const before = await logLen(h);
      p.release();
      const r = await req;
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.reordered).toBe(true);
      expect(r.body.ops[0]).toMatchObject({ state: 'acked', result: null, requery: true });
      expect((await waitExit(h, 75, before)).reason).toBe('reordered');
      await waitLive(h);
      await expectEqualToPeer(h);
      const again = await write(h, 'POST', '/v1/transactions', body, key);
      expect(again.status).toBe(200);
      expect(again.body.reordered).toBe(true);
      expect(again.body.results).toEqual([null]);
      expect(again.body.ops[0]).toMatchObject({ result: null, requery: true });
      await h.stop();
    },
    180_000
  );

  timed(
    '5. proxy drops the ack frame, op returns via catch-up ⇒ reordered from the dequeue observer',
    async () => {
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'noack' });
      await waitLive(h);
      let dropped = 0;
      p.dropFrames((f, d) => (hdlAck(f, d) ? (dropped++, true) : false));
      const key = newKey();
      const before = await logLen(h);
      const req = write(h, 'POST', '/v1/transactions', tx('Ack dropped', 333), key);
      await waitUntil('ack dropped', () => dropped > 0 || undefined, 10_000);
      p.closeClient(1012, 'bench reconnect'); // the reconnect's catch-up brings the op back with no ack
      const r = await req;
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.reordered).toBe(true);
      expect(r.body.ops[0]).toMatchObject({ state: 'acked', version: null, requery: true });
      expect((await waitExit(h, 75, before)).reason).toBe('reordered');
      await waitLive(h);
      await expectEqualToPeer(h);
      await h.stop();
    },
    180_000
  );

  timed(
    '6. out-of-band restore during a 2-op PATCH ⇒ 202 at once, exit 77 within 10 s, next start drains op 2',
    async () => {
      const target = await peerTx('Patch target 6');
      await space.peer.waitSynced();
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'oob' });
      await waitLive(h);
      let first: string | undefined;
      let held = false;
      p.holdFrames((f, d) => {
        if (!hdlOut(f, d)) return false;
        first ??= frameId(f);
        return frameId(f) !== first && (held = true); // op 1 goes out and is acked; op 2 waits
      });
      const key = newKey();
      const before = await logLen(h);
      const req = write(
        h,
        'PATCH',
        `/v1/transactions/${target}`,
        { memo: 'oob memo', payee: 'oob payee' },
        key
      );
      await waitUntil('op 2 held', () => held || undefined, 15_000);
      const t0 = Date.now();
      await space.peer.uploadOutOfBand();
      const r = await req;
      const answeredMs = Date.now() - t0;
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      expect(r.body.status).toBe('pending');
      expect(r.body.ops.map((o) => o.state)).toEqual(['acked', 'queued']);
      expect(answeredMs).toBeLessThan(5_000);
      const exit = await waitExit(h, 77, before, 10_000);
      const exitMs = Date.now() - t0;
      p.release(); // the next start sends op 2
      expect(exit.reason).toMatch(/out_of_band|blob_newer/);
      expect(exitMs).toBeLessThan(10_000);
      await waitLive(h, 120_000);
      expect(codes((await h.exits()).slice(before))).toEqual([77, 75]);
      const rec = await record(h, key);
      expect(rec.ops.map((o) => `${o.state}:${o.drained === true}`)).toEqual([
        'acked:false',
        'acked:true',
      ]);
      await expectEqualToPeer(h);
      await h.stop();
    },
    180_000
  );

  timed(
    "7. 202'd op acked after a reconnect at version ≠ base+1 ⇒ reordered persisted, exit 75",
    async () => {
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'late' });
      await waitLive(h);
      let held = false;
      p.holdFrames((f, d) => (hdlOut(f, d) ? (held = true) : false));
      const key = newKey();
      const req = write(h, 'POST', '/v1/transactions', tx('Late ack', 444), key);
      await waitUntil('own frame held', () => held || undefined, 10_000);
      await peerTx('Peer during the hold');
      await space.peer.waitSynced();
      const r = await req; // 30 s
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      expect(r.body.status).toBe('pending');
      const before = await logLen(h);
      await p.down();
      p.release(); // nothing held survives the drop; the reconnect resends
      await p.up();
      expect((await waitExit(h, 75, before)).reason).toBe('reordered');
      const rec = await record(h, key);
      expect(rec.reordered).toBe(true);
      expect(rec.ops[0]!.state).toBe('acked');
      await waitLive(h);
      await expectEqualToPeer(h);
      await h.stop();
    },
    180_000
  );

  timed(
    '8. peer out-of-band upload while the socket is down after a headless write ⇒ exit 77 on reconnect',
    async () => {
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'down77' });
      await waitLive(h);
      expect((await write(h, 'POST', '/v1/transactions', tx('Before the drop', 555))).status).toBe(
        200
      );
      const before = await logLen(h);
      await p.down();
      await space.peer.waitSynced();
      await space.peer.uploadOutOfBand();
      await sleep(500);
      expect(await logLen(h)).toBe(before); // nothing seen while down
      await p.up();
      expect((await waitExit(h, 77, before, 60_000)).reason).toMatch(/blob_newer|out_of_band/);
      await waitLive(h);
      expect(codes((await h.exits()).slice(before))).toEqual([77]);
      await h.stop();
    },
    180_000
  );

  // ------------------------------------------------------------------ quarantine and restores with writes
  timed(
    '9. quarantine with writes: 503 quarantine_pending, admin ack ⇒ writes open',
    async () => {
      const s = await rawSpace(server.url);
      const h = await writer(s, { via: await newProxy(), tag: 'q9' });
      await waitLive(h);
      await h.stop();
      const bad = await injectMutation(server.url, s, badUpdate(s));
      const before = await logLen(h);
      await h.relaunch();
      await waitLive(h, 90_000);
      expect(codes((await h.exits()).slice(before))).toEqual([77]);
      expect(await quarantined(h)).toEqual([
        expect.objectContaining({ key: bad.id, acked: false, covered: false, tainted: false }),
      ]);
      const blocked = await write(h, 'POST', '/v1/ops/payees.add', { name: 'Blocked' });
      expect(blocked).toEqual({ status: 503, body: { error: 'quarantine_pending' } });
      expect(
        (await api(h, `/v1/admin/quarantine/${encodeURIComponent(bad.id)}/ack`, { method: 'POST' }))
          .status
      ).toBe(200);
      const open = await write(h, 'POST', '/v1/ops/payees.add', { name: 'After ack' });
      expect(open.status, JSON.stringify(open.body)).toBe(200);
      await h.stop();
    },
    180_000
  );

  timed(
    '10. outbox non-empty at start + injected catch-up failure ⇒ exit 77, never live while the startup outbox is non-empty',
    async () => {
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 's10' });
      await waitLive(h);
      await h.relaunch({ crashAt: 'after_outbox_add_before_send' });
      await waitLive(h);
      let before = await logLen(h);
      await write(h, 'POST', '/v1/transactions', tx('Startup outbox', 666)).catch(() => undefined);
      await waitExit(h, 137, before);
      p.holdFrames(hdlOut); // the startup drain cannot end
      const o = observe(h);
      before = await logLen(h);
      await h.relaunch();
      await h.waitState('restoring', 60_000);
      await waitUntil(
        'startup catch-up settled',
        async () => typeof (await h.status()).cursor === 'number' || undefined,
        30_000
      );
      await sleep(1_000);
      forceRestore(p, space.spaceId, (await h.status()).cursor as number);
      const exit = await waitExit(h, 77, before, 30_000);
      p.release();
      await waitLive(h, 120_000);
      await o.stop();
      expect(exit.reason).toBe('restore_queued');
      expect(codes((await h.exits()).slice(before))).toEqual([77, 75]);
      const liveWithOutbox = o.obs.filter((x) => x.state === 'live' && x.outbox > 0);
      expect(liveWithOutbox).toEqual([]);
      expect(o.obs.some((x) => x.state === 'restoring' && x.outbox > 0)).toBe(true);
      await expectEqualToPeer(h);
      await h.stop();
    },
    240_000
  );

  timed(
    '11. checkApiHealth false during apply_failed ⇒ exit 77 (open episode at reconnect); quarantine at next start ⇒ one more 77 ⇒ live',
    async () => {
      const s = await rawSpace(server.url);
      const p = await newProxy();
      const h = await writer(s, { via: p, tag: 'q11' });
      await waitLive(h);
      const before = await logLen(h);
      for (let i = 0; i < 5; i++) p.respondOnce('HEAD', '/api/v1/health', { status: 503 });
      const bad = await injectMutation(server.url, s, badUpdate(s)); // a live failure: upstream restores, the download finds the API down
      const first = await waitExit(h, 77, before, 60_000);
      p.clearCanned();
      expect(first.reason).toBe('episode_unfinished');
      await waitLive(h, 120_000);
      const log = (await h.exits()).slice(before);
      expect(log.map((l) => `${l.code}:${l.reason}`)).toEqual([
        '77:episode_unfinished',
        '77:quarantine',
      ]);
      expect(await quarantined(h)).toEqual([
        expect.objectContaining({ key: bad.id, tainted: false }),
      ]);
      await h.stop();
    },
    240_000
  );

  timed(
    '12. live peer failure while connected ⇒ one restore, quarantine, exit 77 once, live with key skipped',
    async () => {
      const s = await rawSpace(server.url);
      const h = await writer(s, { via: await newProxy(), tag: 'q12' });
      await waitLive(h);
      const before = await logLen(h);
      const halts0 = (await haltReasons(h)).length;
      const bad = await injectMutation(server.url, s, badUpdate(s));
      await waitExit(h, 77, before, 60_000);
      await waitLive(h, 90_000);
      expect((await h.exits()).slice(before).map((l) => `${l.code}:${l.reason}`)).toEqual([
        '77:quarantine',
      ]);
      const halts = (await haltReasons(h)).slice(halts0);
      expect(count(halts, (r) => r === 'restore_inproc')).toBe(1);
      expect(count(halts, (r) => r === 'quarantine')).toBe(1);
      expect(await quarantined(h)).toEqual([
        expect.objectContaining({ key: bad.id, version: bad.version, tainted: false }),
      ]);
      expect((await h.status()).cursor).toBe(bad.version);
      await h.stop();
    },
    180_000
  );

  timed(
    '13. peer edit of a row our queued delete removed, met during the startup drain ⇒ edit dropped (the delete wins, ops registry), no quarantine, drain ends with exit 75, equal to the peer',
    async () => {
      const target = await peerTx('Edited after delete');
      await space.peer.uploadNow(); // the snapshot holds the row: the reapplied delete finds it
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 't13' });
      await waitLive(h);
      let held = false;
      p.holdFrames((f, d) => (hdlOut(f, d) ? (held = true) : false));
      void write(h, 'DELETE', `/v1/transactions/${target}`, undefined).catch(() => undefined);
      await waitUntil('delete frame held', () => held || undefined, 10_000);
      let before = await logLen(h);
      await h.kill('SIGKILL');
      await waitExit(h, 137, before);
      // ordered by the server before our delete, which it has not seen
      await space.peer.write('transactions.updateColumn', {
        id: target,
        columnName: 'Memo',
        newValue: 'peer edit',
        budgetId: space.budgetId,
      });
      await space.peer.waitSynced();
      before = await logLen(h);
      const halts0 = (await haltReasons(h)).length;
      await h.relaunch();
      await h.waitState('restoring', 60_000);
      // the catch-up meets the edit after the reapplied delete: skipped as an edit of a deleted row, no failure
      await waitUntil(
        'startup catch-up past the edit',
        async () =>
          ((await h.status()).cursor as number | null) === space.peer.cursor() || undefined,
        30_000
      );
      expect(await quarantined(h)).toEqual([]);
      p.release();
      const exit = await waitExit(h, 75, before, 60_000);
      expect(exit.reason).toMatch(/^drain_(complete|ended)$/);
      await waitLive(h, 120_000);
      expect(codes((await h.exits()).slice(before))).toEqual([75]);
      expect((await haltReasons(h)).slice(halts0)).toEqual([]); // no restore, no quarantine
      expect(await quarantined(h)).toEqual([]);
      await expectEqualToPeer(h); // the peer applied the edit, then our delete: the row is gone on both
      await h.stop();
    },
    300_000
  );

  timed(
    '14. transient apply failure (FX fetch failing once) ⇒ in-process restore, retry succeeds, live with no exit',
    async () => {
      const ref = `bench14-${randomBytes(4).toString('hex')}`;
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'fx14' });
      await waitLive(h);
      // a pushed USD transaction (its add fetches the 2025-01-15 rate, which succeeds)
      await space.peer.write('transactions.add', {
        budgetId: space.budgetId,
        accountId: usdAccount,
        date: '2025-01-15',
        payee: 'FX push',
        outflow: 5000,
        importIdentities: [
          {
            operationId: `push:${ref}`,
            fileRowKey: `push:${ref}`,
            sourceKey: 'push-api',
            currency: 'USD',
            date: '2025-01-15',
            inflow: 0,
            outflow: 5000,
            payee: 'FX push',
            memo: '',
          },
        ],
      });
      await expectEqualToPeer(h);
      const before = await logLen(h);
      const n0 = await inproc(h);
      const fx0 = count(p.log, (l) => l.path === '/api/v1/exchange-rates');
      p.respondOnce('GET', '/api/v1/exchange-rates', { status: 500, body: 'boom' });
      // updatePushedTransaction reprices on a date change and throws ValidationError when no rate comes back
      await space.peer.write('transactions.updateByRef', {
        budgetId: space.budgetId,
        messageId: ref,
        fields: { date: '2025-06-16' },
      });
      await waitUntil(
        'in-process restore counted',
        async () => (await inproc(h)) === n0 + 1 || undefined,
        30_000
      );
      await waitLive(h);
      await expectEqualToPeer(h);
      expect(await h.exits()).toHaveLength(before); // no exit
      expect(await quarantined(h)).toEqual([]);
      const fx = p.log
        .filter((l) => l.path === '/api/v1/exchange-rates')
        .slice(fx0)
        .map((l) => l.status);
      expect(fx[0]).toBe(500);
      expect(fx).toContain(200);
      await h.stop();
    },
    180_000
  );

  timed(
    '15. blob without X-Mutation-Version (non-empty log) ⇒ halt bootstrap_failed:unbound_blob',
    async () => {
      const p = await newProxy();
      p.stripHeader('/api/v1/database/blob', 'x-mutation-version');
      const h = await writer(space, { via: p, tag: 'unb' });
      await h.waitState('halted', 60_000);
      expect((await h.status()).reason).toBe('bootstrap_failed:unbound_blob');
      expect(await haltReasons(h)).toEqual(['bootstrap_failed:unbound_blob']);
      expect(await h.exits()).toEqual([]);
      await h.stop();
    },
    120_000
  );

  // ------------------------------------------------------------------ nacks, admin drop, gate
  let gateWriter: HeadlessHandle;

  timed(
    '16. admin drop outside outbox_blocked ⇒ 409',
    async () => {
      gateWriter = await writer(space, { via: await newProxy(), tag: 'gate' });
      await waitLive(gateWriter);
      const r = await write(gateWriter, 'POST', '/v1/transactions', tx('Acked, not droppable', 10));
      expect(r.status).toBe(200);
      const drop = await api(gateWriter, `/v1/admin/outbox/${r.body.mutationIds[0]}/drop`, {
        method: 'POST',
      });
      expect(drop.status).toBe(409);
      expect((await gateWriter.status()).state).toBe('live');
    },
    120_000
  );

  timed(
    '17. injected storage_error nack ⇒ 202 then exactly one log entry',
    async () => {
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'nack-se' });
      await waitLive(h);
      let target: string | undefined;
      let dropping = true;
      p.dropFrames((f, d) => {
        if (!hdlOut(f, d)) return false;
        target ??= frameId(f);
        return dropping; // the server sees nothing until the request has answered 202
      });
      const pre = await head(space);
      const key = newKey();
      const req = write(h, 'POST', '/v1/transactions', tx('Nack storage', 777), key);
      await waitUntil('own frame dropped', () => target || undefined, 10_000);
      p.inject({ type: 'mutation_nack', id: target, code: 'storage_error' }, 'toClient');
      const r = await req;
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      expect(r.body.status).toBe('pending');
      expect((await h.status()).last_nack).toMatchObject({ id: target, code: 'storage_error' });
      expect((await h.status()).state).toBe('live');
      dropping = false; // upstream resends (sweep)
      await waitUntil(
        'acked after the resend',
        async () => (await record(h, key)).ops[0]!.state === 'acked' || undefined,
        90_000,
        500
      );
      expect((await grownSince(space, pre)).map((e) => e.id)).toEqual([target]);
      expect(
        (await write(h, 'POST', '/v1/transactions', tx('Nack storage', 777), key)).status
      ).toBe(200);
      await h.stop();
    },
    180_000
  );

  timed(
    '18. injected invalid nack ⇒ outbox_blocked across a restart, admin drop, then 409 on the key',
    async () => {
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'nack-inv' });
      await waitLive(h);
      let target: string | undefined;
      p.dropFrames((f, d) => {
        if (!hdlOut(f, d)) return false;
        target ??= frameId(f);
        return true; // never reaches the server
      });
      const key = newKey();
      const body = tx('Nack invalid', 888);
      const req = write(h, 'POST', '/v1/transactions', body, key);
      await waitUntil('own frame dropped', () => target || undefined, 10_000);
      p.inject({ type: 'mutation_nack', id: target, code: 'invalid' }, 'toClient');
      await h.waitState('outbox_blocked', 30_000);
      const st = await h.status();
      expect(st).toMatchObject({
        reason: 'nack_blocked',
        outbox_divergent: true,
        last_nack: { id: target, code: 'invalid' },
      });
      const r = await req;
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      await h.stop();
      await h.relaunch();
      await h.waitState('outbox_blocked', 60_000);
      expect((await h.status()).reason).toBe('nack_blocked');
      expect((await write(h, 'POST', '/v1/transactions', body, key)).body.status).toBe('blocked');
      const before = await logLen(h);
      const drop = await api<{ dropped: string[] }>(h, `/v1/admin/outbox/${target}/drop`, {
        method: 'POST',
      });
      expect(drop).toEqual({ status: 200, body: { dropped: [target] } });
      expect((await waitExit(h, 75, before)).reason).toBe('admin_drop');
      await waitLive(h);
      const again = await write(h, 'POST', '/v1/transactions', body, key);
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({
        error: 'dropped',
        ops: [{ id: target, state: 'dropped' }],
      });
      expect((await serverLog(server.url, space)).some((e) => e.id === target)).toBe(false);
      await h.stop();
    },
    180_000
  );

  timed(
    '19. write while the socket is down ⇒ 503',
    async () => {
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'wsdown' });
      await waitLive(h);
      await p.down();
      await sleep(1_000);
      const r = await write(h, 'POST', '/v1/transactions', tx('Socket down', 1), newKey(), {
        once: true,
      });
      expect(r.status).toBe(503);
      expect(['not_ready', 'pending']).toContain((r.body as unknown as { error: string }).error);
      await p.up();
      await h.stop();
    },
    120_000
  );

  timed(
    '20. budget with one continuous rule ⇒ transactions.add lands with no rules.execute, rules_in_budget 1',
    async () => {
      await space.peer.write('rules.create', {
        input: {
          budgetId: space.budgetId,
          name: 'Bench continuous',
          mode: 'continuous',
          enabled: true,
          conditions: [{ field: 'payee', operator: 'contains', value: 'Rule match' }],
          actions: [{ type: 'memo.set', payload: { memo: 'set by rule' } }],
        },
      });
      await space.peer.waitSynced();
      await waitUntil(
        'rules_in_budget 1',
        async () => (await gateWriter.status()).rules_in_budget === 1 || undefined,
        10_000
      );
      const pre = await head(space);
      const r = await write(gateWriter, 'POST', '/v1/transactions', tx('Rule match', 20));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      await sleep(1_000);
      const grown = await grownSince(space, pre);
      expect(grown.map((e) => e.op)).toEqual(['transactions.add']);
      expect(grown[0]!.id).toBe(r.body.mutationIds[0]);
      expect((await gateWriter.status()).rules_in_budget).toBe(1);
      await gateWriter.stop();
    },
    120_000
  );

  // ------------------------------------------------------------------ apply throws
  timed(
    '21. addTransfer with equal accounts ⇒ 422, exit 76; 6 in 10 min ⇒ 429',
    async () => {
      const h = await writer(space, { via: await newProxy(), tag: 'x76' });
      await waitLive(h);
      const same = {
        source: { accountId, date: DATE, outflow: 100 },
        destination: { accountId, date: DATE, inflow: 100 },
      };
      for (let i = 1; i <= 6; i++) {
        const before = await logLen(h);
        const r = await write(h, 'POST', '/v1/transfers', same);
        expect(r.status, `attempt ${i}: ${JSON.stringify(r.body)}`).toBe(422);
        expect(r.body.error).toBe('failed');
        expect((await waitExit(h, 76, before)).reason).toBe('apply_throw');
        await waitLive(h);
      }
      const r = await write(h, 'POST', '/v1/transfers', same);
      expect(r).toEqual({ status: 429, body: { error: 'rebuild_window' } });
      expect(count(await h.exits(), (l) => l.code === 76)).toBe(6);
      await h.stop();
    },
    300_000
  );

  timed(
    '22. 2-op PATCH whose op 2 throws in apply ⇒ restoring at once, 200 partial after op 1 ack, exit 76; retry ⇒ same 200 partial, op 2 never executes',
    async () => {
      const h = await writer(space, { via: await newProxy(), tag: 'p22' });
      await waitLive(h);
      const transfer = await write(h, 'POST', '/v1/transfers', {
        source: { accountId, date: DATE, outflow: 300 },
        destination: { accountId: account2, date: DATE, inflow: 300 },
      });
      expect(transfer.status, JSON.stringify(transfer.body)).toBe(200);
      const leg = (transfer.body.results![0] as { sourceId: number }).sourceId;
      const pre = await head(space);
      const before = await logLen(h);
      const o = observe(h);
      const key = newKey();
      // an on-budget ↔ on-budget transfer leg refuses a category in apply (core updateTransactionColumn)
      const body = { memo: 'Op 1 lands', categoryId: firstCategory() };
      const r = await write(h, 'PATCH', `/v1/transactions/${leg}`, body, key);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.partial).toBe(true);
      expect(r.body.ops.map((x) => x.state)).toEqual(['acked', 'failed']);
      expect((await waitExit(h, 76, before)).reason).toBe('apply_throw');
      await o.stop();
      expect(o.obs.some((x) => x.state === 'restoring' && x.reason === 'apply_throw')).toBe(true);
      await waitLive(h);
      const again = await write(h, 'PATCH', `/v1/transactions/${leg}`, body, key);
      expect(again.status).toBe(200);
      expect(again.body).toEqual(r.body);
      await sleep(500);
      const grown = await grownSince(space, pre);
      expect(grown.map((e) => e.id)).toEqual([r.body.mutationIds[0]]); // op 2 never reached the log
      expect(grown[0]).toMatchObject({
        op: 'transactions.updateColumn',
        args: { columnName: 'Memo', newValue: 'Op 1 lands' },
      });
      expect(await h.exits()).toHaveLength(before + 1); // the retry answered from the ledger: no second 76
      await expectEqualToPeer(h);
      await h.stop();
    },
    180_000
  );

  // Not reachable end to end: the only multi-op route is PATCH (updateColumn × n, setCleared). updateColumn's
  // prepare throws only for an accountid column (not in UPDATE_COLUMN_ALLOWED) and setCleared has no prepare,
  // so no validated PATCH can make op 2 throw in prepare. Covered by test/engine.test.ts (prepare-phase throw).
  it.todo(
    '23. 2-op PATCH whose op 2 throws in prepare ⇒ 200 partial, no rebuild (unreachable through the routes: see comment)'
  );

  // SELF_HOST_JWT_TTL_HOURS is whole hours (server config.go: int, 0 ⇒ 24 h) and the headless refreshes 5 min
  // before expiry: the shortest real refresh happens 55 min after login.
  it.skipIf(!process.env.HEADLESS_BENCH_JWT)(
    '24. short SELF_HOST_JWT_TTL_HOURS ⇒ token refreshed without a halt',
    async () => {
      const srv = await startServer({ env: { SELF_HOST_JWT_TTL_HOURS: '1' } });
      try {
        const s = await rawSpace(srv.url);
        const p = await Proxy.start(srv.origin, { spreadClientIps: true });
        proxies.push(p);
        const h = await writer(s, { via: p, tag: 'jwt' });
        await waitLive(h);
        const logins = () =>
          count(p.log, (l) => l.path === '/api/v1/auth/local/login' && l.status === 200);
        expect(logins()).toBe(1);
        await waitUntil('token refreshed', () => logins() >= 2 || undefined, 70 * 60_000, 5_000);
        await sleep(65 * 60_000 - 55 * 60_000); // past the first token's expiry
        expect((await h.status()).state).toBe('live');
        expect(await h.haltsLog()).toEqual([]);
        expect(
          (await write(h, 'POST', '/v1/ops/payees.add', { name: 'After refresh' })).status
        ).toBe(200);
        await h.stop();
      } finally {
        await srv.stop();
      }
    },
    90 * 60_000
  );

  timed(
    '25. multi-currency write ⇒ GET /exchange-rates seen',
    async () => {
      const p = await newProxy();
      const h = await writer(space, { via: p, tag: 'fx25' });
      await waitLive(h);
      const r = await write(
        h,
        'POST',
        '/v1/transactions',
        tx('FX write', 2500, usdAccount, '2024-09-17')
      );
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(
        p.log.some(
          (l) => l.method === 'GET' && l.path === '/api/v1/exchange-rates' && l.status === 200
        )
      ).toBe(true);
      await expectEqualToPeer(h); // the converted amount equals the peer's (same server rate)
      await h.stop();
    },
    120_000
  );

  timed(
    '26. proxy saw only allowlisted calls',
    async () => {
      for (const p of proxies) expect(p.onlyAllowed(ALLOWED)).toEqual([]);
      expect(proxies.some((p) => p.log.some((l) => l.path === '/api/v1/exchange-rates'))).toBe(
        true
      ); // a write path was covered
    },
    30_000
  );
});
