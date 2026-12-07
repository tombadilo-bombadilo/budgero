// Payload parity: the same user actions, sent as the web app's hooks send them straight through the op registry
// (direct-ops.ts: runMutationPipeline, rules off, executeMutationOp) and as REST requests through the headless
// write path (real HTTP route → validateArgs / wrappers / ownership / live checks → WriteEngine →
// buildCoordinator's executeMutation → a real, activated RuntimeCoordinator → outbox), from the same template
// bytes, clock, FX stub and seeded randomUUID ⇒ equal `{op, args, v}` per op, equal results and an equal DB.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compressAndEncryptDatabase,
  encodeSpaceKey,
  mutationFormatVersion,
  type MutationPayload,
} from '@budgero/runtime';
import { StateMachine } from '../src/state.js';
import { Mutex } from '../src/locks.js';
import { Quarantine } from '../src/platform/quarantine.js';
import { OutboxStorage } from '../src/platform/queue-storage.js';
import { installLocalStorageShim } from '../src/platform/storage.js';
import { createHeadlessDatabase, resetLoaderError } from '../src/platform/database.js';
import { servicesFor } from '../src/platform/services.js';
import { buildCoordinator, type CoordinatorHttp } from '../src/runtime/coordinator.js';
import { WriteEngine } from '../src/writes/engine.js';
import type { Verdicts } from '../src/writes/verdict.js';
import { apiFixture, CONFIG, WRITE, type Fixture } from './api-fixture.js';
import { installSeededUuid } from './seeded-uuid.js';
import {
  diffDumps,
  dumpDb,
  installFxStub,
  openDirect,
  resetClock,
  setToday,
  type Direct,
  type Dump,
} from './direct-ops.js';

const SPACE = 'space-parity';
const KEY = new Uint8Array(32).fill(9);
const SEED = 1611;
const MONTH = '2026-10'; // setToday(): 2026-10-16 noon

class FakeWebSocket {
  static OPEN = 1;

  static CONNECTING = 0;

  static CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;

  onopen: (() => void) | null = null;

  onclose: (() => void) | null = null;

  onerror: (() => void) | null = null;

  onmessage: ((e: { data: string }) => void) | null = null;

  constructor(readonly url: string) {}

  send(): void {}

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }
}

type Args = Record<string, unknown>;
type OpCall = { op: string; payload: Args };
/** Ids both sides share: the template's, then each create's result (same autoincrement on both DBs). */
type Refs = Record<string, number>;
interface Step {
  name: string;
  /** What the app sends for this user action (its hook's payload); `uuid` = the dialog's crypto.randomUUID(). */
  app(r: Refs, ctx: { uuid(): string; device: Direct }): OpCall[];
  /** The REST request the headless gets for the same action. */
  rest(r: Refs): { method: string; path: string; body?: unknown };
  /** Stores what the step created, from the app op's result. */
  save?(r: Refs, result: unknown): void;
}

const TX = (r: Refs, over: Args = {}) => ({
  inflow: 0,
  outflow: 12_340,
  accountId: r.acctA,
  categoryId: r.cat1,
  labelId: null,
  date: '2026-10-10',
  memo: 'groceries',
  payee: 'Esselunga',
  transferId: '',
  ...over,
});

/** The month rows' Assigned/Available, as the web app's move reads them. */
const monthRow = (device: Direct, budgetId: number, categoryId: number) =>
  device.services.monthlyBudgets
    .getMonthlyBudget(MONTH, budgetId)
    .find((x) => x.CategoryID === categoryId)!;

/** The web app's move-money payload, after its clamp to the source's available. */
function appMove(
  device: Direct,
  b: number,
  source: number,
  amount: number,
  target: number | 'rta'
): OpCall {
  const src = monthRow(device, b, source);
  const moveAmount = Math.min(amount, Math.max(0, src.Available));
  const assignments = [
    { categoryId: source, amount: src.Assigned - moveAmount, month: MONTH, budgetId: b },
  ];
  if (target !== 'rta')
    assignments.push({
      categoryId: target,
      amount: monthRow(device, b, target).Assigned + moveAmount,
      month: MONTH,
      budgetId: b,
    });
  return { op: 'monthlyBudgets.batchUpsertAssignments', payload: { assignments } };
}

const op = (name: string, payload: Args): OpCall[] => [{ op: name, payload }];
const post = (o: string, body: unknown) => ({ method: 'POST', path: `/v1/ops/${o}`, body });

// Every `allowed` op (op-policy.ts) at least once, plus every wrapper. Where an app hook sends keys the headless
// schema refuses by design, the app payload here is the hook's minus those keys (see the report).
const STEPS: Step[] = [
  {
    name: 'payees.add (budgetId forced over a foreign one)',
    app: (r) => op('payees.add', { budgetId: r.budget, name: 'Esselunga' }),
    rest: () => post('payees.add', { budgetId: 999, name: 'Esselunga' }),
  },
  {
    name: 'categoryGroups.create',
    app: (r) => op('categoryGroups.create', { name: 'Hobbies', budgetId: r.budget }),
    rest: () => post('categoryGroups.create', { name: 'Hobbies' }),
    save: (r, id) => {
      r.group = id as number;
    },
  },
  {
    name: 'categories.create',
    app: (r) =>
      op('categories.create', {
        name: 'Books',
        parentId: r.group,
        budgetId: r.budget,
        note: 'paper',
      }),
    rest: (r) => post('categories.create', { parentId: r.group, name: 'Books', note: 'paper' }),
    save: (r, id) => {
      r.newCat = id as number;
    },
  },
  {
    name: 'categories.updateName',
    app: (r) => op('categories.updateName', { id: r.newCat, name: 'Ebooks' }),
    rest: (r) => post('categories.updateName', { id: r.newCat, name: 'Ebooks' }),
  },
  {
    name: 'categoryGroups.update',
    app: (r) => op('categoryGroups.update', { id: r.group, name: 'Leisure' }),
    rest: (r) => post('categoryGroups.update', { id: r.group, name: 'Leisure' }),
  },
  {
    name: 'categories.moveToNewGroup',
    app: (r) => op('categories.moveToNewGroup', { categoryId: r.cat3, newGroupId: r.group }),
    rest: (r) => post('categories.moveToNewGroup', { categoryId: r.cat3, newGroupId: r.group }),
  },
  {
    name: 'accounts.create',
    app: (r) =>
      op('accounts.create', {
        name: 'Wallet',
        budgetId: r.budget,
        type: 'cash',
        currency: 'EUR',
        balance: 50_000,
        onBudget: true,
      }),
    rest: () =>
      post('accounts.create', {
        name: 'Wallet',
        type: 'cash',
        currency: 'EUR',
        balance: 50_000,
        onBudget: true,
      }),
    save: (r, acc) => {
      r.wallet = (acc as { ID: number }).ID;
    },
  },
  {
    name: 'accounts.update (rename: type/currency sent empty)',
    app: (r) => op('accounts.update', { id: r.wallet, name: 'Pocket', type: '', currency: '' }),
    rest: (r) => post('accounts.update', { id: r.wallet, name: 'Pocket' }),
  },
  {
    name: 'transactions.add with splits (generic op)',
    app: (r) =>
      op('transactions.add', {
        ...TX(r, { categoryId: null, outflow: 30_000, memo: 'split' }),
        budgetId: r.budget,
        splits: [
          {
            categoryId: r.cat1,
            transferAccountId: null,
            memo: 'food',
            payee: 'Esselunga',
            inflow: 0,
            outflow: 20_000,
          },
          {
            categoryId: r.cat2,
            transferAccountId: null,
            memo: 'home',
            payee: 'Esselunga',
            inflow: 0,
            outflow: 10_000,
          },
        ],
      }),
    rest: (r) =>
      post('transactions.add', {
        ...TX(r, { categoryId: null, outflow: 30_000, memo: 'split' }),
        splits: [
          {
            categoryId: r.cat1,
            transferAccountId: null,
            memo: 'food',
            payee: 'Esselunga',
            inflow: 0,
            outflow: 20_000,
          },
          {
            categoryId: r.cat2,
            transferAccountId: null,
            memo: 'home',
            payee: 'Esselunga',
            inflow: 0,
            outflow: 10_000,
          },
        ],
      }),
    save: (r, id) => {
      r.splitTx = id as number;
    },
  },
  {
    name: 'POST /v1/transactions',
    app: (r) => op('transactions.add', { ...TX(r), budgetId: r.budget, cleared: true }),
    rest: (r) => ({ method: 'POST', path: '/v1/transactions', body: { ...TX(r), cleared: true } }),
    save: (r, id) => {
      r.tx = id as number;
    },
  },
  {
    name: 'POST /v1/transfers (transferId generated)',
    app: (r, { uuid }) => {
      const leg = { labelId: null, date: '2026-10-11', memo: 'savings', categoryId: null };
      return op('transactions.addTransfer', {
        budgetId: r.budget,
        transferId: uuid(),
        source: {
          inflow: 0,
          outflow: 40_000,
          accountId: r.acctA,
          ...leg,
          payee: 'Transfer : Savings',
        },
        destination: {
          inflow: 40_000,
          outflow: 0,
          accountId: r.acctB,
          ...leg,
          payee: 'Transfer : Checking',
        },
      });
    },
    rest: (r) => {
      const leg = { labelId: null, date: '2026-10-11', memo: 'savings', categoryId: null };
      return {
        method: 'POST',
        path: '/v1/transfers',
        body: {
          source: {
            inflow: 0,
            outflow: 40_000,
            accountId: r.acctA,
            ...leg,
            payee: 'Transfer : Savings',
          },
          destination: {
            inflow: 40_000,
            outflow: 0,
            accountId: r.acctB,
            ...leg,
            payee: 'Transfer : Checking',
          },
        },
      };
    },
  },
  {
    name: 'PATCH /v1/transactions/{id} (app column spelling, cleared → setCleared)',
    app: (r) =>
      [
        ['Memo', 'weekly shop'],
        ['Payee', 'Coop'],
        ['Date', '2026-10-12'],
        ['CategoryID', r.cat2],
        ['OutflowConverted', 15_000],
      ]
        .map(([columnName, newValue]): OpCall => ({
          op: 'transactions.updateColumn',
          payload: { id: r.tx, columnName, newValue },
        }))
        .concat([{ op: 'transactions.setCleared', payload: { ids: [r.tx], cleared: false } }]),
    rest: (r) => ({
      method: 'PATCH',
      path: `/v1/transactions/${r.tx}`,
      body: {
        cleared: false,
        outflow: 15_000,
        categoryId: r.cat2,
        date: '2026-10-12',
        payee: 'Coop',
        memo: 'weekly shop',
      },
    }),
  },
  {
    name: 'transactions.updateColumn (core spelling normalised)',
    app: (r) =>
      op('transactions.updateColumn', { id: r.tx, columnName: 'InflowConverted', newValue: 1_000 }),
    rest: (r) =>
      post('transactions.updateColumn', {
        id: r.tx,
        columnName: 'inflow_converted',
        newValue: 1_000,
      }),
  },
  {
    name: 'transactions.setCleared',
    app: (r) => op('transactions.setCleared', { ids: [r.tx], cleared: true }),
    rest: (r) => post('transactions.setCleared', { ids: [r.tx], cleared: true }),
  },
  {
    name: 'transactions.saveSplits',
    app: (r) =>
      op('transactions.saveSplits', {
        transactionId: r.splitTx,
        amount: { inflow: 0, outflow: 36_000, currency: 'converted' },
        splits: [
          {
            category_id: r.cat1,
            transfer_account_id: null,
            memo: 'food',
            payee: 'Esselunga',
            inflow: 0,
            outflow: 26_000,
          },
          {
            category_id: r.cat3,
            transfer_account_id: null,
            memo: 'fun',
            payee: 'Esselunga',
            inflow: 0,
            outflow: 10_000,
          },
        ],
      }),
    rest: (r) =>
      post('transactions.saveSplits', {
        transactionId: r.splitTx,
        amount: { inflow: 0, outflow: 36_000, currency: 'converted' },
        splits: [
          {
            category_id: r.cat1,
            transfer_account_id: null,
            memo: 'food',
            payee: 'Esselunga',
            inflow: 0,
            outflow: 26_000,
          },
          {
            category_id: r.cat3,
            transfer_account_id: null,
            memo: 'fun',
            payee: 'Esselunga',
            inflow: 0,
            outflow: 10_000,
          },
        ],
      }),
  },
  {
    name: 'PUT /v1/months/{m}/categories/{id}/assigned',
    app: (r) =>
      op('monthlyBudgets.upsertAssignment', {
        categoryId: r.cat1,
        amount: 200_000,
        month: MONTH,
        budgetId: r.budget,
      }),
    rest: (r) => ({
      method: 'PUT',
      path: `/v1/months/${MONTH}/categories/${r.cat1}/assigned`,
      body: { amount: 200_000 },
    }),
  },
  {
    name: 'monthlyBudgets.upsertAssignment (generic op)',
    app: (r) =>
      op('monthlyBudgets.upsertAssignment', {
        categoryId: r.cat2,
        amount: 50_000,
        month: MONTH,
        budgetId: r.budget,
      }),
    rest: (r) =>
      post('monthlyBudgets.upsertAssignment', { categoryId: r.cat2, amount: 50_000, month: MONTH }),
  },
  {
    name: 'POST /v1/months/{m}/move category → category (amount clamped to Available)',
    app: (r, { device }) => [appMove(device, r.budget, r.cat1, 500_000, r.cat2)],
    rest: (r) => ({
      method: 'POST',
      path: `/v1/months/${MONTH}/move`,
      body: { from: r.cat1, to: r.cat2, amount: 500_000 },
    }),
  },
  {
    name: 'POST /v1/months/{m}/move category → rta',
    app: (r, { device }) => [appMove(device, r.budget, r.cat2, 7_000, 'rta')],
    rest: (r) => ({
      method: 'POST',
      path: `/v1/months/${MONTH}/move`,
      body: { from: r.cat2, to: 'rta', amount: 7_000 },
    }),
  },
  {
    name: 'POST /v1/months/{m}/move rta → category (one entry: absolute total)',
    app: (r, { device }) => [
      {
        op: 'monthlyBudgets.batchUpsertAssignments',
        payload: {
          assignments: [
            {
              categoryId: r.newCat,
              amount: monthRow(device, r.budget, r.newCat).Assigned + 3_000,
              month: MONTH,
              budgetId: r.budget,
            },
          ],
        },
      },
    ],
    rest: (r) => ({
      method: 'POST',
      path: `/v1/months/${MONTH}/move`,
      body: { from: 'rta', to: r.newCat, amount: 3_000 },
    }),
  },
  {
    name: 'recurring.create',
    app: (r) =>
      op('recurring.create', {
        input: {
          budgetId: r.budget,
          accountId: r.acctA,
          categoryId: r.cat1,
          name: 'Rent',
          memo: 'flat',
          amount: 80_000,
          direction: 'outflow',
          schedule: { startDate: '2026-10-20', intervalUnit: 'month', intervalCount: 1 },
          notifyDaysBefore: 2,
          active: true,
        },
      }),
    rest: (r) =>
      post('recurring.create', {
        input: {
          accountId: r.acctA,
          categoryId: r.cat1,
          name: 'Rent',
          memo: 'flat',
          amount: 80_000,
          direction: 'outflow',
          schedule: { startDate: '2026-10-20', intervalUnit: 'month', intervalCount: 1 },
          notifyDaysBefore: 2,
          active: true,
        },
      }),
    save: (r, rec) => {
      r.recurring = (rec as { id: number }).id;
    },
  },
  {
    name: 'recurring.update',
    app: (r) =>
      op('recurring.update', { id: r.recurring, patch: { name: 'Rent + bills', amount: 95_000 } }),
    rest: (r) =>
      post('recurring.update', {
        id: r.recurring,
        patch: { name: 'Rent + bills', amount: 95_000 },
      }),
  },
  {
    name: 'accounts.setArchived',
    app: (r) => op('accounts.setArchived', { id: r.wallet, archived: true }),
    rest: (r) => post('accounts.setArchived', { id: r.wallet, archived: true }),
  },
  {
    name: 'DELETE /v1/transactions/{id}',
    app: (r) => op('transactions.delete', { id: r.tx }),
    rest: (r) => ({ method: 'DELETE', path: `/v1/transactions/${r.tx}` }),
  },
];

interface Sent {
  op: string;
  args: Args;
  v: number;
}
interface Side {
  sent: Sent[];
  results: unknown[];
  answers?: string[];
  dump: Dump;
}

/** Dumps a database opened on the bytes: both sides get the same ServiceManager init. */
async function dumpOf(bytes: Uint8Array): Promise<Dump> {
  const d = await openDirect(bytes);
  try {
    return dumpDb(d.db);
  } finally {
    d.close();
  }
}

async function template(): Promise<{ bytes: Uint8Array; refs: Refs }> {
  const db = await createHeadlessDatabase();
  const s = servicesFor(db);
  const budget = await s.budgets.createBudget({
    name: 'B',
    space_id: SPACE,
    display_currency: 'EUR',
    badge_icon: 'x',
    number_format: 'en-US',
    create_default_categories: true,
  } as never);
  const acctA = (
    await s.accounts.createAccount('Checking', budget, 'checking', 'EUR', 1_000_000 as never)
  ).ID;
  const acctB = (await s.accounts.createAccount('Savings', budget, 'savings', 'EUR', 0 as never))
    .ID;
  const cats = s.monthlyBudgets
    .getMonthlyBudget(MONTH, budget)
    .map((x) => x.CategoryID)
    .sort((a, b) => a - b);
  const bytes = await (db as unknown as { backup(): Promise<Uint8Array> }).backup();
  return { bytes, refs: { budget, acctA, acctB, cat1: cats[0]!, cat2: cats[1]!, cat3: cats[2]! } };
}

/** The reference: each action as the web app's hook sends it, straight through the op registry. */
async function runDirect(bytes: Uint8Array, refs: Refs): Promise<Side> {
  const device = await openDirect(bytes);
  const results: unknown[] = [];
  try {
    for (const [i, step] of STEPS.entries()) {
      const restore = installSeededUuid(SEED + i);
      try {
        const calls = step.app(refs, { uuid: () => globalThis.crypto.randomUUID(), device });
        for (const c of calls) results.push(await device.local(c.op, c.payload));
      } finally {
        restore();
      }
      step.save?.(refs, results.at(-1));
    }
    const sent = device.executed.map((m) => ({
      op: m.op,
      args: m.payload as Args,
      v: mutationFormatVersion(m.op, m.payload as Args),
    }));
    return {
      sent,
      results,
      dump: await dumpOf(
        await (device.db as unknown as { backup(): Promise<Uint8Array> }).backup()
      ),
    };
  } finally {
    device.close();
  }
}

/** The headless: real HTTP routes and engine over a real RuntimeCoordinator activated from the same bytes. */
async function runHeadless(bytes: Uint8Array, refs: Refs): Promise<Side> {
  const dir = await mkdtemp(join(tmpdir(), 'hl-parity-'));
  const sent: Sent[] = [];
  const results: unknown[] = [];
  const answers: string[] = [];
  const sm = new StateMachine();
  sm.set('bootstrapping');
  const quarantine = new Quarantine(dir);
  const outbox = new OutboxStorage(dir, {
    onEnqueued: (e: MutationPayload) => void sent.push({ op: e.op, args: e.args, v: e.v! }),
    onDequeued() {},
    onClear() {},
  });
  const blob = (await compressAndEncryptDatabase(bytes, encodeSpaceKey(KEY))).encrypted;
  const http: CoordinatorHttp = {
    getDatabaseState: async () => ({ version: 1, mutation_version: 0 }) as never,
    downloadBlob: async () =>
      ({ data: blob, headers: new Headers({ 'X-Database-Version': '1' }) }) as never,
    listSpaces: async () =>
      [
        {
          space_id: SPACE,
          display_name: 'S',
          owner_user_id: 'u1',
          role: 'owner',
          invitation_status: 'accepted',
          encrypted_space_key: '',
          created_at: '2024-01-01',
        },
      ] as never,
    getProfile: async () => ({ primary_space_id: SPACE }),
    checkApiHealth: async () => true,
    lastBlobBound: () => ({ present: true, value: 0 }),
    lastDatabaseState: () => ({ version: 1, mutation_version: 0 }) as never,
  };
  const built = buildCoordinator({
    dir,
    baseUrl: 'http://budgero.test',
    spaceId: SPACE,
    spaceKey: KEY,
    sm,
    applyPhaseLock: new Mutex(),
    http,
    getToken: async () => 'tok',
    outbox,
    quarantine,
    chains: [],
    startedAt: Date.now(),
    rebuild: () => new Promise<never>(() => {}),
  });
  let fx: Fixture | undefined;
  try {
    await built.activate();
    expect(sm.haltReason).toBeUndefined();
    sm.set('live');
    const db = built.coordinator.getDatabase()!;
    fx = await apiFixture({
      state: 'live',
      db,
      over: { config: { ...CONFIG, spaceId: SPACE, budgetId: refs.budget, readOnly: false } },
    });
    // the engine's dequeue wait answers at once: no server acks here, and the answer is not what is compared
    const verdicts = {
      expect() {},
      highestAck: () => 0,
      waitDequeued: async () => 'all',
    } as unknown as Verdicts;
    fx.ctx.writes = new WriteEngine({
      sm: fx.ctx.sm,
      ledger: fx.ctx.ledger!,
      verdicts,
      applyPhaseLock: fx.ctx.applyPhaseLock,
      dir: fx.ctx.dir,
      quarantine: { blocking: () => false },
      diagnostics: () => ({
        cursor: 0,
        catchUpInProgress: false,
        pendingCount: 0,
        connected: true,
        receiveIdle: true,
      }),
      blobCheckPassed: () => true,
      run: async (spec, onPrepared) => {
        const out = await built.executeMutation(spec, onPrepared);
        results.push(out.result);
        return out;
      },
      exit: () => {},
      halt: async () => {},
    });
    for (const [i, step] of STEPS.entries()) {
      const before = results.length;
      const restore = installSeededUuid(SEED + i);
      try {
        const { method, path, body } = step.rest(refs);
        const res = await fx.req(method, path, WRITE, undefined, {
          headers: {
            'idempotency-key': `parity-step-${String(i).padStart(4, '0')}`,
            'content-type': 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        answers.push(`${res.status} ${step.name}: ${await res.text()}`);
      } finally {
        restore();
      }
      if (results.length === before) break; // the answer says why
      step.save?.(refs, results.at(-1));
    }
    return {
      sent,
      results,
      answers,
      dump: await dumpOf(await (db as unknown as { backup(): Promise<Uint8Array> }).backup()),
    };
  } finally {
    await fx?.close();
    built.coordinator.destroy();
    await quarantine.settled();
    await outbox.chain.settled();
    await rm(dir, { recursive: true, force: true });
  }
}

describe('payload parity: headless REST path vs the op registry called directly', () => {
  let app: Side;
  let hl: Side;

  beforeAll(async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    for (const m of ['log', 'warn', 'info', 'debug'] as const)
      vi.spyOn(console, m).mockImplementation(() => {});
    vi.stubGlobal('WebSocket', FakeWebSocket);
    installLocalStorageShim();
    resetLoaderError();
    installFxStub(); // the provider's URLs only: the REST requests go to the real fetch
    setToday();
    const { bytes, refs } = await template();
    app = await runDirect(bytes, { ...refs });
    hl = await runHeadless(bytes, { ...refs }); // refs again from the template: ids are re-derived, not copied
  }, 60_000);

  afterAll(() => {
    resetClock();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('every allowed op and every wrapper is in the sequence', async () => {
    const { OP_POLICY } = await import('../src/api/op-policy.js');
    const ops = new Set(app.sent.map((m) => m.op));
    expect(OP_POLICY.allowed.filter((o) => !ops.has(o))).toEqual([]);
    expect(ops.has('monthlyBudgets.batchUpsertAssignments')).toBe(true); // /move
  });

  it('every REST request executed (202 pending: no server acks here)', () => {
    expect(hl.answers!.filter((a) => !a.startsWith('202 '))).toEqual([]);
    expect(hl.answers).toHaveLength(STEPS.length);
  });

  it('each op: equal {op, args, v}', () => {
    expect(hl.sent.map((m) => m.op)).toEqual(app.sent.map((m) => m.op));
    for (const [i, m] of app.sent.entries()) expect(hl.sent[i], `op ${i + 1} ${m.op}`).toEqual(m);
  });

  it('each op: equal result', () => {
    // createdAt / updatedAt: SQL datetime('now'), not on the clock seam (dumpDb ignores them too)
    const strip = (r: unknown[]) =>
      JSON.parse(
        JSON.stringify(r, (k, v) => (k === 'createdAt' || k === 'updatedAt' ? undefined : v))
      );
    expect(strip(hl.results)).toEqual(strip(app.results));
  });

  it('final DB: equal dumpDb', () => {
    expect(diffDumps(app.dump, hl.dump)).toEqual([]);
  });
});
