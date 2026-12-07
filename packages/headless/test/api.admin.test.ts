import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { OutboxRejectedError } from '../src/platform/queue-storage.js';
import type { HeadlessState } from '../src/state.js';
import { adminRoutes } from '../src/api/routes-admin.js';
import type { ApiCtx } from '../src/startup.js';
import { ADMIN, apiFixture, entry, record, type Fixture } from './api-fixture.js';

let f: Fixture | undefined;
beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(async () => {
  await f?.close();
  f = undefined;
  vi.restoreAllMocks();
});

const Q = { version: 7, op: 'transactions.add', error: { name: 'E', message: 'm' }, at: 'now' };

/** Record key-1: op a nacked, op b queued (both in the outbox), op c already acked; plus an unrelated queued op. */
const setup = (state: HeadlessState) =>
  apiFixture({
    state,
    seed: async ({ ledger, quarantine, outbox }) => {
      await outbox.save('space', [entry('hdl_a'), entry('hdl_b'), entry('hdl_other')]);
      await ledger.upsert(
        record('key-1', [
          { opId: 'hdl_a', state: 'nacked' },
          { opId: 'hdl_b', state: 'queued' },
          { opId: 'hdl_c', state: 'acked' },
        ])
      );
      await ledger.upsert(record('key-2', [{ opId: 'hdl_other', state: 'queued' }]));
      await quarantine.upsert({ key: 'k1', ...Q });
      await quarantine.upsert({ key: 'version:9', ...Q });
    },
  });
const post = (path: string) => f!.req('POST', path, ADMIN);

describe('quarantine ack', () => {
  it('ack sets acked=true (and shows in /v1/status)', async () => {
    f = await setup('restoring');
    expect((await post('/v1/admin/quarantine/k1/ack')).status).toBe(200);
    expect(f.ctx.quarantine!.entries().find((e) => e.key === 'k1')!.acked).toBe(true);
    const status = await (await f.req('GET', '/v1/status', ADMIN)).json();
    expect(status.quarantined.find((e: { key: string }) => e.key === 'k1')).toEqual({
      key: 'k1',
      version: 7,
      op: 'transactions.add',
      error: Q.error,
      acked: true,
      covered: false,
      tainted: false,
    });
  });

  it('a version:N key is matched; unknown key ⇒ 404', async () => {
    f = await setup('live');
    expect((await post('/v1/admin/quarantine/version%3A9/ack')).status).toBe(200);
    expect((await post('/v1/admin/quarantine/nope/ack')).status).toBe(404);
  });
});

describe('quarantine retry', () => {
  it('retry in bootstrapping ⇒ 409 and nothing changes', async () => {
    f = await setup('bootstrapping');
    const res = await post('/v1/admin/quarantine/k1/retry');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'state' });
    expect(f.ctx.quarantine!.entries().map((e) => e.key)).toContain('k1');
    expect(f.exits).toEqual([]);
  });

  it('retry in live ⇒ entry removed, restoring, exit 77 scheduled', async () => {
    f = await setup('live');
    expect((await post('/v1/admin/quarantine/k1/retry')).status).toBe(200);
    expect(f.ctx.quarantine!.entries().map((e) => e.key)).toEqual(['version:9']);
    expect(f.ctx.sm.state).toBe('restoring');
    await vi.waitFor(() => expect(f!.exits).toEqual([[77, 'quarantine_retry']]));
  });
});

describe('quarantine retry exit timing', () => {
  it("the exit runs only after the response's 'finish'", async () => {
    const order: string[] = [];
    const emit = ServerResponse.prototype.emit;
    vi.spyOn(ServerResponse.prototype, 'emit').mockImplementation(function (
      this: ServerResponse,
      ev: string | symbol,
      ...a: unknown[]
    ) {
      if (ev === 'finish') order.push('finish');
      return emit.call(this, ev, ...a);
    });
    f = await apiFixture({
      state: 'live',
      seed: ({ quarantine }) => quarantine.upsert({ key: 'k1', ...Q }),
      over: { exit: () => void order.push('exit') },
    });
    expect((await post('/v1/admin/quarantine/k1/retry')).status).toBe(200);
    await vi.waitFor(() => expect(order).toContain('exit'));
    expect(order.indexOf('finish')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('finish')).toBeLessThan(order.indexOf('exit'));
  });
});

describe('admin routes without stores', () => {
  it('ack, retry and drop answer 404, never throw', async () => {
    const ctx = { exit: vi.fn() } as unknown as ApiCtx;
    for (const r of adminRoutes)
      expect(await r.handle(ctx, ['k1'], new URLSearchParams())).toMatchObject({ status: 404 });
    expect(ctx.exit).not.toHaveBeenCalled();
  });
});

describe('outbox drop', () => {
  it('drop in live ⇒ 409, outbox untouched', async () => {
    f = await setup('live');
    expect((await post('/v1/admin/outbox/hdl_a/drop')).status).toBe(409);
    expect([...f.ctx.outbox!.currentIds()]).toEqual(['hdl_a', 'hdl_b', 'hdl_other']);
    expect(f.exits).toEqual([]);
  });

  it('drop in outbox_blocked on the nacked record ⇒ every op of it dropped, saves rejected, exit 75', async () => {
    f = await setup('outbox_blocked');
    const res = await post('/v1/admin/outbox/hdl_b/drop'); // any op id of the record
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ dropped: ['hdl_a', 'hdl_b'] });
    const ledger = f.ctx.ledger!;
    expect(ledger.byKey('key-1')!.ops.map((o) => o.state)).toEqual(['dropped', 'dropped', 'acked']);
    expect(ledger.byKey('key-2')!.ops[0]!.state).toBe('queued');
    expect([...f.ctx.outbox!.currentIds()]).toEqual(['hdl_other']); // only this record's ops left the outbox
    await expect(f.ctx.outbox!.save('space', [entry('hdl_a')])).rejects.toBeInstanceOf(
      OutboxRejectedError
    );
    await vi.waitFor(() => expect(f!.exits).toEqual([[75, 'admin_drop']]));
  });

  it('outbox empty after dropping a record that held every queued op', async () => {
    f = await apiFixture({
      state: 'outbox_blocked',
      seed: async ({ ledger, outbox }) => {
        await outbox.save('space', [entry('hdl_a')]);
        await ledger.upsert(record('key-1', [{ opId: 'hdl_a', state: 'nacked' }]));
      },
    });
    expect((await post('/v1/admin/outbox/hdl_a/drop')).status).toBe(200);
    expect(f.ctx.outbox!.currentIds().size).toBe(0);
  });

  it('in outbox_blocked: a record with no nacked op ⇒ 409; unknown id ⇒ 404', async () => {
    f = await setup('outbox_blocked');
    expect((await post('/v1/admin/outbox/hdl_other/drop')).status).toBe(409);
    expect((await post('/v1/admin/outbox/hdl_nope/drop')).status).toBe(404);
    expect(f.exits).toEqual([]);
  });

  it('a client that aborts during the lock wait ⇒ the drop still completes and exit 75 is scheduled', async () => {
    f = await setup('outbox_blocked');
    const release = await f.ctx.applyPhaseLock.acquire();
    const ac = new AbortController();
    const pending = f
      .req('POST', '/v1/admin/outbox/hdl_a/drop', ADMIN, ac.signal)
      .catch((e: Error) => e.name);
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    expect(await pending).toBe('AbortError');
    release();
    await vi.waitFor(() => expect(f!.exits).toEqual([[75, 'admin_drop']]));
    expect([...f.ctx.outbox!.currentIds()]).toEqual(['hdl_other']);
  });

  it('a durable write failure after rejectSaves ⇒ halt durable_write_failed, 500, no exit', async () => {
    f = await setup('outbox_blocked');
    vi.spyOn(f.ctx.ledger!, 'upsert').mockRejectedValueOnce(new Error('ENOSPC'));
    const res = await post('/v1/admin/outbox/hdl_a/drop');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'durable_write_failed' });
    expect(f.halts).toEqual(['durable_write_failed']);
    expect(f.ctx.sm.state).toBe('halted');
    expect(f.exits).toEqual([]);
    expect(f.ctx.outbox!.currentIds().has('hdl_a')).toBe(true);
  });

  it('outbox.dropIds failure ⇒ halt durable_write_failed', async () => {
    f = await setup('outbox_blocked');
    vi.spyOn(f.ctx.outbox!, 'dropIds').mockRejectedValueOnce(new Error('EIO'));
    expect((await post('/v1/admin/outbox/hdl_a/drop')).status).toBe(500);
    expect(f.halts).toEqual(['durable_write_failed']);
  });

  it('a nacked op no longer in the outbox does not qualify the record ⇒ 409', async () => {
    f = await apiFixture({
      state: 'outbox_blocked',
      seed: async ({ ledger, outbox }) => {
        await outbox.save('space', [entry('hdl_b')]);
        await ledger.upsert(
          record('key-1', [
            { opId: 'hdl_a', state: 'nacked' },
            { opId: 'hdl_b', state: 'queued' },
          ])
        );
      },
    });
    expect((await post('/v1/admin/outbox/hdl_b/drop')).status).toBe(409);
    expect(f.exits).toEqual([]);
  });

  it('waits for the apply-phase lock', async () => {
    f = await setup('outbox_blocked');
    const release = await f.ctx.applyPhaseLock.acquire();
    const pending = post('/v1/admin/outbox/hdl_a/drop');
    await new Promise((r) => setTimeout(r, 50));
    expect(f.ctx.outbox!.currentIds().has('hdl_a')).toBe(true);
    release();
    expect((await pending).status).toBe(200);
  });
});

describe('/v1/status counters', () => {
  it('restores_inproc_24h counts the restore_inproc lines of halts.log', async () => {
    f = await setup('live');
    await writeFile(
      join(f.ctx.dir, 'halts.log'),
      `${JSON.stringify({ ts: new Date().toISOString(), reason: 'restore_inproc' })}\n`
    );
    const body = await (await f.req('GET', '/v1/status', ADMIN)).json();
    expect(body).toMatchObject({ restores_inproc_24h: 1, outbox_size: 3, stale: false });
  });
});
