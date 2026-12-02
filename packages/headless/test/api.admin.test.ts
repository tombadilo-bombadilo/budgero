import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HeadlessState } from '../src/state.js';
import { ADMIN, apiFixture, type Fixture } from './api-fixture.js';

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

const setup = (state: HeadlessState) =>
  apiFixture({
    state,
    seed: async ({ quarantine }) => {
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

describe('/v1/status counters', () => {
  it('restores_inproc_24h counts the restore_inproc lines of halts.log', async () => {
    f = await setup('live');
    await writeFile(
      join(f.ctx.dir, 'halts.log'),
      `${JSON.stringify({ ts: new Date().toISOString(), reason: 'restore_inproc' })}\n`
    );
    const body = await (await f.req('GET', '/v1/status', ADMIN)).json();
    expect(body).toMatchObject({ restores_inproc_24h: 1, stale: false });
  });
});
