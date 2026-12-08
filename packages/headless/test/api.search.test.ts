import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceManager, type Services } from '@budgero/core/browser';
import type { DatabaseAdapter } from '@budgero/core/database/interface.js';
import { asMilli, ZERO_MILLI, type MilliUnits } from '@budgero/core/money/index.js';
import { createHeadlessDatabase } from '../src/platform/database.js';
import { apiFixture, READ, type Fixture } from './api-fixture.js';

// Search, amount, status filters of GET /v1/transactions and GET /v1/transactions/duplicates.
let db: unknown;
let s: Services;
let mine: number;
let eur: number; // EUR checking
let usd: number; // USD card
let btc: number; // BTC wallet (1e8 per unit)
let savings: number;
let cat: number;
let rent: number;
const ids: Record<string, number> = {};
let f: Fixture;

const m = (v: number) => v as MilliUnits;

beforeAll(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  db = await createHeadlessDatabase();
  const sm = new ServiceManager();
  await sm.initialize(db as DatabaseAdapter);
  s = sm.getServices();
  mine = await s.budgets.createBudget({
    name: 'Mine',
    display_currency: 'EUR',
    badge_icon: 'x',
    number_format: 'en-US',
    create_default_categories: true,
  });
  eur = (await s.accounts.createAccount('Checking', mine, 'checking', 'EUR', ZERO_MILLI)).ID;
  usd = (await s.accounts.createAccount('Card', mine, 'checking', 'USD', ZERO_MILLI)).ID;
  btc = (await s.accounts.createAccount('Wallet', mine, 'checking', 'BTC', ZERO_MILLI)).ID;
  savings = (await s.accounts.createAccount('Savings', mine, 'savings', 'EUR', ZERO_MILLI)).ID;
  const cats = s.categories.getAllCategories(mine);
  cat = cats.find((c) => c.Name === 'Groceries')!.ID;
  rent = cats.find((c) => c.Name === 'Rent' || c.Name === 'Rent/Mortgage')?.ID ?? cats[1]!.ID;
  const add = async (
    key: string,
    o: {
      acct?: number;
      out?: number;
      inn?: number;
      day?: string;
      memo?: string;
      payee?: string;
      transferId?: string;
      cleared?: boolean;
      category?: number;
      rate?: number;
    }
  ) => {
    ids[key] = await s.transactions.addTransaction(
      asMilli(o.inn ?? 0),
      asMilli(o.out ?? 0),
      o.acct ?? eur,
      o.category ?? cat,
      mine,
      o.day ?? '2026-11-05',
      o.memo ?? '',
      o.transferId ?? '',
      o.payee ?? '',
      null,
      o.rate ?? (o.acct === btc ? 80_000 : o.acct === usd ? 0.9 : null),
      false,
      [],
      o.cleared ?? false
    );
  };
  await add('lidl', {
    out: 12_500,
    memo: 'weekly shop INV-7781',
    payee: 'Lidl',
    day: '2026-11-01',
  });
  await add('lidlAgain', { out: 12_500, payee: 'Lidl', day: '2026-11-03' }); // duplicate of lidl (2 days)
  await add('lidlLate', { out: 12_500, payee: 'Lidl', day: '2026-11-16' }); // same amount, 13 days later
  await add('salary', { inn: 2_000_000, payee: 'Employer', day: '2026-11-02', cleared: true });
  await add('usdCoffee', { acct: usd, out: 12_500, payee: 'Cafe', day: '2026-11-04' });
  await add('btcBuy', { acct: btc, inn: 150_000, payee: 'Exchange', day: '2026-11-04' }); // 0.0015 BTC
  await add('btcBig', { acct: btc, inn: 1_250_000_000, payee: 'Exchange', day: '2026-11-06' }); // 12.5 BTC
  // a transfer Checking → Savings: two legs, same TransferID
  await add('trOut', { out: 50_000, day: '2026-11-07', transferId: 'tr-1' });
  await add('trIn', { acct: savings, inn: 50_000, day: '2026-11-07', transferId: 'tr-1' });
  // a split with line memos
  await add('split', { out: 30_000, payee: 'Market', day: '2026-11-08' });
  await s.transactions.saveSplitTransaction(ids.split!, {
    splits: [
      {
        CategoryID: cat,
        Memo: 'apples',
        Payee: '',
        InflowConverted: ZERO_MILLI,
        OutflowConverted: m(10_000),
        OrderIndex: 0,
      },
      {
        CategoryID: rent,
        Memo: 'deposit for stall',
        Payee: 'Landlord Co',
        InflowConverted: ZERO_MILLI,
        OutflowConverted: m(20_000),
        OrderIndex: 1,
      },
    ],
  });
  // an imported row with a bank reference and the bank's original text
  await add('bank', { out: 4_200, payee: 'Netflix', day: '2026-11-09' });
  s.importHistory!.duplicates.record(ids.bank!, {
    operationId: 'op-bank-1',
    fileRowKey: '["simplefin-v1","ACT-9","TXN-ABC-123"]',
    sourceKey: '["simplefin-v1","ACT-9","TXN-ABC-123"]',
    date: '2026-11-09',
    inflow: 0,
    outflow: 4_200,
    payee: 'NFLX*DIGITAL 0042',
    memo: 'card 1234',
    currency: 'EUR',
  });
  await add('pushed', { out: 900, payee: 'Bakery', day: '2026-11-10' });
  s.importHistory!.duplicates.record(ids.pushed!, {
    operationId: 'push:msg-777',
    fileRowKey: 'push:msg-777',
    sourceKey: 'push-api',
    date: '2026-11-10',
    inflow: 0,
    outflow: 900,
    payee: 'Bakery',
    memo: '',
    currency: '',
  });
  // statuses: cleared + reconciled on Savings, uncleared otherwise
  await add('recon', { acct: savings, out: 1_000, day: '2026-10-01', cleared: true });
  s.transactions.reconcileAccount(savings, '2026-10-15', { clearedOnly: true });
  await add('clearedOnly', { acct: savings, out: 2_000, day: '2026-10-20', cleared: true });
  vi.restoreAllMocks();
});
afterAll(() => {
  db = undefined;
});
beforeEach(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  f = await apiFixture({ state: 'live', db });
});
afterEach(async () => {
  await f.close();
  vi.restoreAllMocks();
});

const get = async (path: string) => {
  const res = await f.req('GET', path, READ);
  return { status: res.status, body: await res.json() };
};
const idsOf = async (qs: string) => {
  const { status, body } = await get(`/v1/transactions?${qs}`);
  expect(status, qs).toBe(200);
  return (body.data as { ID: number }[]).map((t) => t.ID).sort((a, b) => a - b);
};
const sorted = (...keys: string[]) => keys.map((k) => ids[k]!).sort((a, b) => a - b);

describe('GET /v1/transactions query', () => {
  it('searches memo, any case, and words must all match', async () => {
    expect(await idsOf('query=inv-7781')).toEqual(sorted('lidl'));
    expect(await idsOf('query=WEEKLY%20lidl')).toEqual(sorted('lidl')); // memo word + payee word
    expect(await idsOf('query=weekly%20aldi')).toEqual([]);
  });

  it('searches split lines (memo, payee, category)', async () => {
    expect(await idsOf('query=apples')).toEqual(sorted('split'));
    expect(await idsOf('query=landlord')).toEqual(sorted('split'));
  });

  it('searches the transfer label and account names', async () => {
    expect(await idsOf('query=transfer:')).toEqual(sorted('trOut', 'trIn'));
    // words may match different fields: "savings" is trIn's account and trOut's transfer label
    expect(await idsOf(`query=transfer:%20savings&account=${eur}`)).toEqual(sorted('trOut'));
    expect(await idsOf('query=wallet')).toEqual(sorted('btcBuy', 'btcBig'));
  });

  it('searches import references: bank transaction id, original bank text, push message_id', async () => {
    expect(await idsOf('query=txn-abc-123')).toEqual(sorted('bank'));
    expect(await idsOf('query=nflx*digital')).toEqual(sorted('bank'));
    expect(await idsOf('query=msg-777')).toEqual(sorted('pushed'));
    // opaque keys are not searched
    expect(await idsOf('query=op-bank-1')).toEqual([]);
    expect(await idsOf('query=simplefin')).toEqual([]);
  });

  it('query is trimmed; blank means no filter; over 200 characters ⇒ 422', async () => {
    expect(await idsOf('query=%20%20inv-7781%20')).toEqual(sorted('lidl'));
    const all = (await get('/v1/transactions?limit=1')).body.page.total;
    expect((await get('/v1/transactions?query=%20&limit=1')).body.page.total).toBe(all);
    const { status, body } = await get(`/v1/transactions?query=${'x'.repeat(201)}`);
    expect(status).toBe(422);
    expect(body).toMatchObject({ error: 'schema', field: 'query' });
    expect((await get(`/v1/transactions?query=${'x'.repeat(200)}`)).status).toBe(200);
  });
});

describe('GET /v1/transactions amounts', () => {
  it('amount (units) is the exact size of the account amount; works across currencies with the same scale', async () => {
    expect(await idsOf('amount=12500')).toEqual(
      sorted('lidl', 'lidlAgain', 'lidlLate', 'usdCoffee')
    );
    expect(await idsOf(`amount=12500&account=${usd}`)).toEqual(sorted('usdCoffee'));
  });

  it('minAmount / maxAmount bound the size; direction picks the sign', async () => {
    expect(await idsOf(`minAmount=40000&maxAmount=60000&account=${eur}`)).toEqual(sorted('trOut'));
    expect(await idsOf(`direction=inflow&account=${eur}`)).toEqual(sorted('salary'));
    expect(await idsOf(`direction=outflow&minAmount=1000000`)).toEqual([]);
    expect(await idsOf(`direction=inflow&minAmount=1000000`)).toEqual(
      sorted('salary', 'btcBig') // 1e6 units: 1000 EUR, 0.01 BTC
    );
  });

  it('amountFormat=decimal converts per row: 12.5 is 12.50 EUR/USD and 12.5 BTC', async () => {
    expect(await idsOf('amount=12.5&amountFormat=decimal')).toEqual(
      sorted('lidl', 'lidlAgain', 'lidlLate', 'usdCoffee', 'btcBig')
    );
    expect(await idsOf('amount=0.0015&amountFormat=decimal')).toEqual(sorted('btcBuy'));
    expect(await idsOf('minAmount=10&maxAmount=13&amountFormat=decimal&direction=inflow')).toEqual(
      sorted('btcBig')
    );
    // a fiat row never matches a decimal finer than its storage (0.0125 EUR is 12.5 milliunits)
    expect(await idsOf('amount=0.0125&amountFormat=decimal')).toEqual([]);
  });

  it('bad amounts ⇒ 422 with the field', async () => {
    for (const [q, field] of [
      ['amount=-5', 'amount'],
      ['amount=1.5', 'amount'], // units are whole
      ['minAmount=abc', 'minAmount'],
      ['maxAmount=1.123456789&amountFormat=decimal', 'maxAmount'],
      ['minAmount=10&maxAmount=5', 'maxAmount'],
      ['amountFormat=cents', 'amountFormat'],
      ['direction=up', 'direction'],
    ]) {
      const { status, body } = await get(`/v1/transactions?${q}`);
      expect(status, q).toBe(422);
      expect(body, q).toMatchObject({ error: 'schema', field });
    }
  });
});

describe('GET /v1/transactions status', () => {
  it('uncleared, cleared (not reconciled), reconciled', async () => {
    const q = `account=${savings}`;
    expect(await idsOf(`${q}&status=reconciled`)).toEqual(sorted('recon'));
    expect(await idsOf(`${q}&status=cleared`)).toEqual(sorted('clearedOnly'));
    expect(await idsOf(`${q}&status=uncleared`)).toEqual(sorted('trIn'));
  });

  it('cleared=true|false still works (reconciled counts as cleared)', async () => {
    const q = `account=${savings}`;
    expect(await idsOf(`${q}&cleared=true`)).toEqual(sorted('recon', 'clearedOnly'));
    expect(await idsOf(`${q}&cleared=false`)).toEqual(sorted('trIn'));
    // both, agreeing: the narrower status applies
    expect(await idsOf(`${q}&cleared=true&status=reconciled`)).toEqual(sorted('recon'));
    expect(await idsOf(`${q}&cleared=false&status=uncleared`)).toEqual(sorted('trIn'));
  });

  it('a bad or contradicting status ⇒ 422 field status', async () => {
    for (const q of [
      'status=pending',
      'status=uncleared&cleared=true',
      'status=reconciled&cleared=false',
    ]) {
      const { status, body } = await get(`/v1/transactions?${q}`);
      expect(status, q).toBe(422);
      expect(body, q).toMatchObject({ error: 'schema', field: 'status' });
    }
  });

  it('page.total counts the filtered rows; paging still works', async () => {
    const { body } = await get('/v1/transactions?query=lidl&limit=2&offset=1');
    expect(body.page).toEqual({ total: 3, limit: 2, offset: 1, hasMore: false });
    expect(body.data).toHaveLength(2);
    const first = await get('/v1/transactions?amount=12500&limit=1');
    expect(first.body.page).toMatchObject({ total: 4, hasMore: true });
  });
});

describe('GET /v1/transactions/duplicates', () => {
  type Group = {
    accountId: number;
    account: string;
    amount: number;
    transactions: { ID: number; Date: string }[];
  };
  const groups = async (qs = '') => {
    const { status, body } = await get(`/v1/transactions/duplicates${qs ? `?${qs}` : ''}`);
    expect(status, qs).toBe(200);
    return body as { data: Group[]; page: { total: number } };
  };

  it('finds the pair: same account, same signed amount, within 3 days', async () => {
    const { data, page } = await groups();
    expect(page.total).toBe(1);
    expect(data[0]).toMatchObject({ accountId: eur, account: 'Checking', amount: -12_500 });
    expect(data[0]!.transactions.map((t) => t.ID)).toEqual([ids.lidl, ids.lidlAgain]);
  });

  it('never pairs the two legs of one transfer, nor a different account or sign', async () => {
    const all = (await groups('days=14')).data.flatMap((g) => g.transactions.map((t) => t.ID));
    expect(all).not.toContain(ids.trOut);
    expect(all).not.toContain(ids.trIn);
    expect(all).not.toContain(ids.usdCoffee); // same size, other account
  });

  it('days is the window: 1 misses the 2-day pair, 2 finds it, 14 chains the far one too', async () => {
    expect((await groups('days=1')).page.total).toBe(0);
    expect((await groups('days=2')).page.total).toBe(1);
    expect((await groups('days=0')).page.total).toBe(0);
    const wide = await groups('days=14');
    expect(wide.page.total).toBe(1);
    expect(wide.data[0]!.transactions.map((t) => t.ID)).toEqual([
      ids.lidl,
      ids.lidlAgain,
      ids.lidlLate,
    ]);
  });

  it('account, since and until narrow the rows', async () => {
    expect((await groups(`account=${usd}`)).page.total).toBe(0);
    expect((await groups('since=2026-11-02')).page.total).toBe(0);
    expect((await groups('until=2026-11-03')).page.total).toBe(1);
  });

  it('bad arguments ⇒ 422', async () => {
    for (const [q, field] of [
      ['days=15', 'days'],
      ['days=-1', 'days'],
      ['days=x', 'days'],
      ['account=abc', 'account'],
      ['since=2026-02-31', 'since'],
    ]) {
      const { status, body } = await get(`/v1/transactions/duplicates?${q}`);
      expect(status, q).toBe(422);
      expect(body, q).toMatchObject({ error: 'schema', field });
    }
  });
});
