import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MutationPayload } from '@budgero/runtime';
import { Ledger, type LedgerRecord, type OpState } from '../src/platform/ledger.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bh-ledger-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const m = (id: string): MutationPayload => ({
  id,
  baseVersion: 1,
  v: 2,
  op: 'noop',
  args: {},
  timestamp: new Date('2026-11-01T00:00:00Z'),
  spaceId: 's1',
});
const rec = (key: string, ops: [string, OpState, boolean?][]): LedgerRecord => ({
  key,
  bodyHash: 'h',
  nonce: 'n',
  base: 1,
  reordered: false,
  partial: false,
  generated: {},
  ops: ops.map(([opId, state, withEntry = true]) => ({
    opId,
    state,
    ...(withEntry ? { entry: m(opId) } : {}),
  })),
});
const DAY = 86_400_000;

describe('Ledger file', () => {
  it('ledger.json holds decrypted args => written 0600', async () => {
    await new Ledger(dir, () => false).upsert(rec('k', [['a', 'queued']]));
    expect((await stat(join(dir, 'ledger.json'))).mode & 0o777).toBe(0o600);
  });
});

describe('Ledger.reconcile', () => {
  it('queued op missing from the outbox => append its entry', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(rec('k', [['a', 'queued']]));
    const r = l.reconcile(new Set(), []);
    expect(r.append.map((e) => e.id)).toEqual(['a']);
    expect(r.remove).toEqual([]);
  });

  it('queued op missing with no stored entry => failed, later ops skipped', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(
      rec('k', [
        ['a', 'queued', false],
        ['b', 'queued'],
      ])
    );
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    const r = l.reconcile(new Set(['b']), [m('b')]);
    expect(String(write.mock.calls[0][0])).toContain('no stored entry');
    write.mockRestore();
    expect(r.append).toEqual([]);
    expect(l.byKey('k')!.ops.map((o) => o.state)).toEqual(['failed', 'skipped']);
  });

  it('dropped id present in the outbox => remove', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(rec('k', [['a', 'dropped']]));
    expect(l.reconcile(new Set(['a']), [m('a')])).toEqual({ append: [], remove: ['a'] });
  });

  it('acked id present in the outbox => remove', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(rec('k', [['a', 'acked']]));
    expect(l.reconcile(new Set(['a']), [m('a')])).toEqual({ append: [], remove: ['a'] });
  });

  it('unknown => queued if present, else failed + later ops skipped (mutates records)', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(rec('k1', [['a', 'unknown']]));
    await l.upsert(
      rec('k2', [
        ['b', 'unknown'],
        ['c', 'intent'],
      ])
    );
    const r = l.reconcile(new Set(['a']), [m('a')]);
    expect(r).toEqual({ append: [], remove: [] });
    expect(l.byOpId('a')!.ops[0].state).toBe('queued');
    expect(l.byKey('k2')!.ops.map((o) => o.state)).toEqual(['failed', 'skipped']);
    await l.save();
    const reloaded = new Ledger(dir, () => false);
    await reloaded.load();
    expect(reloaded.byOpId('c')!.ops[1].state).toBe('skipped');
    expect(reloaded.byOpId('a')!.ops[0].entry!.timestamp).toBeInstanceOf(Date);
  });
});

describe('Ledger', () => {
  it('load rejects a record without key/ops => config:ledger.json', async () => {
    await writeFile(join(dir, 'ledger.json'), JSON.stringify({ records: [{ key: 'k' }] }));
    await expect(new Ledger(dir, () => false).load()).rejects.toMatchObject({
      reason: 'config:ledger.json',
    });
  });

  it('byKey returns a copy', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(rec('k', [['a', 'queued']]));
    l.byKey('k')!.ops[0].state = 'acked';
    expect(l.byKey('k')!.ops[0].state).toBe('queued');
  });

  it('setOpState merges and persists', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(rec('k', [['a', 'intent']]));
    await l.setOpState('a', { state: 'acked', version: 9 });
    const disk = JSON.parse(await readFile(join(dir, 'ledger.json'), 'utf8'));
    expect(disk.records[0].ops[0]).toMatchObject({ opId: 'a', state: 'acked', version: 9 });
  });

  it('prune removes an old all-terminal record not in the outbox', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(
      rec('k', [
        ['a', 'acked'],
        ['b', 'skipped'],
      ])
    );
    await l.prune(new Date(Date.now() + 31 * DAY));
    expect(l.records()).toEqual([]);
    expect(l.byOpId('a')).toBeUndefined();
  });

  it('prune keeps a 40-day record with a queued op', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(
      rec('k', [
        ['a', 'acked'],
        ['b', 'queued'],
      ])
    );
    await l.prune(new Date(Date.now() + 40 * DAY));
    expect(l.records().length).toBe(1);
  });

  it('prune keeps an acked record whose id is still in the outbox', async () => {
    const l = new Ledger(dir, (id) => id === 'a');
    await l.upsert(rec('k', [['a', 'acked']]));
    await l.prune(new Date(Date.now() + 40 * DAY));
    expect(l.records().length).toBe(1);
  });

  it('prune keeps a recent all-terminal record', async () => {
    const l = new Ledger(dir, () => false);
    await l.upsert(rec('k', [['a', 'acked']]));
    await l.prune(new Date(Date.now() + 29 * DAY));
    expect(l.records().length).toBe(1);
  });
});
