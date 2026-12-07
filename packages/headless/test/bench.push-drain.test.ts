import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MutationEncryption } from '@budgero/runtime';
import {
  BENCH_ORIGIN,
  createSpace,
  startServer,
  type BenchServer,
  type BenchSpace,
  type HeadlessHandle,
} from '../bench/index.js';
import { installFetchBaseUrl } from '../src/platform/http.js';
import { api, serverLog, startHeadless, waitLive, waitUntil } from './bench.helpers.js';

// Push API queue drain against a self-host server image (HEADLESS_BENCH_IMAGE, see bench/README.md):
//   HEADLESS_BENCH=1 pnpm --filter @budgero/headless exec vitest run test/bench.push-drain.test.ts
// An integration POSTs to /push; a write-mode headless applies it with no browser open.
describe.skipIf(!process.env.HEADLESS_BENCH).sequential('push queue drain (bench)', () => {
  let server: BenchServer;
  let space: BenchSpace;
  let h: HeadlessHandle;
  let accountId: number;
  let pushToken: string;

  const call = async (path: string, init: RequestInit & { token: string; json?: unknown }) => {
    const res = await fetch(`${server.url}${path}`, {
      ...init,
      headers: {
        Origin: BENCH_ORIGIN,
        Authorization: `Bearer ${init.token}`,
        ...(init.json ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.json ? JSON.stringify(init.json) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };
  const push = async (op: string, args: Record<string, unknown>, messageId = randomUUID()) => {
    const enc = await MutationEncryption.fromSpaceKey(space.spaceKey);
    const encrypted_payload = await enc.encryptMutation({ v: 2, op, args }); // v2 = milliunits
    const r = await call('/push', {
      method: 'POST',
      token: pushToken,
      json: { encrypted_payload, message_id: messageId },
    });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    return messageId;
  };
  const pending = async () =>
    ((await call(`/push/queue?space_id=${space.spaceId}`, { method: 'GET', token: space.token }))
      .body.items ?? []) as unknown[];
  const rows = async () =>
    (
      await api<{ data: { Payee: string; OutflowConverted: number }[] }>(
        h,
        '/v1/transactions?limit=50',
        { role: 'read' }
      )
    ).body.data;

  beforeAll(async () => {
    server = await startServer();
    installFetchBaseUrl(server.url);
    space = await createSpace(server.url, { budgetName: 'Push drain' });
    const r = (await space.peer.write('accounts.create', {
      budgetId: space.budgetId,
      name: 'Checking',
      type: 'checking',
      currency: 'EUR',
      onBudget: true,
      balance: 0,
    })) as { ID?: number; id?: number };
    accountId = (r.ID ?? r.id)!;
    pushToken = (await call('/push/token', { method: 'POST', token: space.token })).body.token;
    expect(pushToken).toBeTruthy();
  }, 180_000);
  afterAll(async () => {
    await h?.stop();
    await server?.stop();
  });

  it('a push queued while the headless runs lands in the budget with no browser, once, and the queue empties', async () => {
    h = await startHeadless(space, server.url, { config: { readOnly: false } });
    await waitLive(h);
    const ref = await push('transactions.add', {
      budgetId: space.budgetId,
      accountId,
      date: '2026-11-27',
      payee: 'Pushed payee',
      outflow: 90_000,
      memo: '',
    });
    await waitUntil(
      'pushed row read back',
      async () => (await rows()).some((t) => t.Payee === 'Pushed payee'),
      120_000,
      1000
    );
    await waitUntil('queue empty', async () => (await pending()).length === 0, 30_000, 500);
    const row = (await rows()).filter((t) => t.Payee === 'Pushed payee');
    expect(row).toHaveLength(1);
    expect(row[0]!.OutflowConverted).toBe(90_000);
    const log = await serverLog(server.url, space);
    const adds = log.filter(
      (e) =>
        e.op === 'transactions.add' &&
        (e.args.importIdentities as { operationId: string }[] | undefined)?.[0]?.operationId ===
          `push:${ref}`
    );
    expect(adds.map((e) => e.id.startsWith('pushq_'))).toEqual([true]);
  }, 180_000);

  it('a read-only headless leaves the queue alone', async () => {
    await h.stop();
    h = await startHeadless(space, server.url, { config: { readOnly: true } });
    await waitLive(h);
    await push('transactions.add', {
      budgetId: space.budgetId,
      accountId,
      date: '2026-11-27',
      payee: 'Solo web',
      outflow: 1000,
      memo: '',
    });
    await new Promise((r) => setTimeout(r, 5000));
    expect(await pending()).toHaveLength(1);
    expect((await rows()).some((t) => t.Payee === 'Solo web')).toBe(false);
  }, 120_000);
});
