// A stand-in for the headless worker bundle: same CLI (`--config-dir <dir>`), same files
// (config.json, access.key, space.key, tokens → api-port), a tiny REST API with fixed data.
// Behaviour knobs in <dir>/fake.json: {"exitCodes":[75], "bootMs":0, "pending503":0,
// "haltAfterMs":0, "haltReason":"auth_failed"} (halt = /v1/status says halted, as after a revoked key).
// Each start appends a line to <dir>/fake-starts; each write request to <dir>/fake-writes.jsonl.
import { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const dir = process.argv[process.argv.indexOf('--config-dir') + 1];
const read = (f) => {
  try {
    return readFileSync(join(dir, f), 'utf8');
  } catch {
    return undefined;
  }
};
const knobs = JSON.parse(read('fake.json') ?? '{}');
const starts = (read('fake-starts') ?? '').split('\n').filter(Boolean).length;
appendFileSync(join(dir, 'fake-starts'), `${process.pid}\n`);

const log = (level, msg) =>
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, msg })}\n`);

// the checks the real worker makes on a CLI profile
const config = JSON.parse(read('config.json') ?? 'null');
const mode = (f) => statSync(join(dir, f)).mode & 0o777;
if (
  !config ||
  config.auth !== 'accessKey' ||
  config.port !== 0 ||
  'user' in config ||
  mode('access.key') !== 0o600 ||
  mode('space.key') !== 0o600 ||
  mode('tokens') !== 0o600 ||
  !/^bgk_[A-Za-z0-9_-]{43,}$/.test(read('access.key').trim())
) {
  log('error', 'config:invalid');
  process.exit(1);
}
const token = /^cli:admin:([A-Za-z0-9_-]{16,})$/m.exec(read('tokens'))?.[1];

const exitCode = (knobs.exitCodes ?? [])[starts];
if (exitCode !== undefined) {
  log('warn', `exiting ${exitCode}`);
  process.exit(exitCode);
}

const bootAt = Date.now() + (knobs.bootMs ?? 0);
let pendingLeft = knobs.pending503 ?? 0;

const accounts = [
  {
    ID: 1,
    Name: 'Checking',
    Currency: 'EUR',
    Type: 'Checking',
    BalanceNative: 1234500,
    UnclearedNative: 4500,
    OnBudget: true,
    BudgetID: 1,
  },
  {
    ID: 2,
    Name: 'Savings',
    Currency: 'EUR',
    Type: 'Savings',
    BalanceNative: 5000000,
    OnBudget: true,
    BudgetID: 1,
  },
  {
    ID: 3,
    Name: 'Old card',
    Currency: 'EUR',
    Type: 'Credit',
    BalanceNative: 0,
    OnBudget: true,
    Archived: true,
    BudgetID: 1,
  },
];
const groups = [
  { ID: 10, Name: 'Bills', Position: 1 },
  { ID: 11, Name: 'Everyday', Position: 2 },
  { ID: 12, Name: 'Income', Position: 0 },
];
const categories = [
  { ID: 100, Name: 'Rent', CategoryGroupID: 10, Position: 1 },
  { ID: 101, Name: 'Groceries', CategoryGroupID: 11, Position: 1 },
  { ID: 102, Name: 'Fun', CategoryGroupID: 11, Position: 2 },
  { ID: 103, Name: 'Income', CategoryGroupID: 12, Position: 1 },
];
const txs = [
  {
    ID: 501,
    Date: '2026-12-05',
    CategoryID: 101,
    Category: 'Groceries',
    Memo: '',
    Payee: 'Lidl',
    Reconciled: false,
    Cleared: true,
    InflowConverted: 0,
    OutflowConverted: 12500,
    InflowNative: 0,
    OutflowNative: 12500,
    AccountID: 1,
    Account: 'Checking',
  },
  {
    ID: 500,
    Date: '2026-12-01',
    CategoryID: 103,
    Category: 'Income',
    Memo: 'pay',
    Payee: 'Employer',
    Reconciled: true,
    Cleared: true,
    InflowConverted: 2000000,
    OutflowConverted: 0,
    AccountID: 1,
    Account: 'Checking',
  },
];

// a second budget of the same space: one connection covers both
const budgets = [
  { id: 1, name: 'Household budget', currency: 'EUR' },
  { id: 2, name: 'Vacation', currency: 'USD' },
];
const second = {
  '/v1/accounts': [
    {
      ID: 4,
      Name: 'Travel card',
      Currency: 'USD',
      Type: 'Credit',
      BalanceNative: -50000,
      OnBudget: true,
      BudgetID: 2,
    },
  ],
  '/v1/category-groups': [{ ID: 20, Name: 'Trip', Position: 1 }],
  '/v1/categories': [{ ID: 200, Name: 'Hotels', CategoryGroupID: 20, Position: 1 }],
  '/v1/transactions': [],
};

const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    if (req.headers.authorization !== `Bearer ${token}`)
      return send(res, 401, { error: 'unauthorized' });
    const live = Date.now() >= bootAt;
    const halted = knobs.haltAfterMs !== undefined && Date.now() >= bootAt + knobs.haltAfterMs;
    const state = halted ? 'halted' : live ? 'live' : 'bootstrapping';
    if (url.pathname === '/v1/status')
      return send(res, 200, {
        state,
        reason: halted ? (knobs.haltReason ?? 'auth_failed') : null,
        stale: !live,
        outbox_size: 0,
        serverVersion: '1.25.0',
        bundledVersion: '1.25.0',
      });
    const budgetParam = url.searchParams.get('budgetId');
    const budgetId = budgetParam === null ? config.budgetId : Number(budgetParam);
    if (url.pathname !== '/v1/budgets' && !budgets.some((b) => b.id === budgetId))
      return send(res, 404, { error: 'budget_not_found' });
    if (req.method === 'GET') {
      if (!live) return send(res, 503, { error: 'not_ready' });
      if (url.pathname === '/v1/budgets')
        return send(res, 200, {
          data: budgets.map((b) => ({ ...b, isDefault: b.id === config.budgetId })),
          stale: false,
        });
      const data = (
        budgetId === 2
          ? second
          : {
              '/v1/accounts': accounts,
              '/v1/category-groups': groups,
              '/v1/categories': categories,
              '/v1/transactions': txs,
            }
      )[url.pathname];
      if (url.pathname === '/v1/transactions' && data) {
        const limit = Number(url.searchParams.get('limit') ?? 100);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        return send(res, 200, {
          data: data.slice(offset, offset + limit),
          stale: false,
          page: { total: data.length, limit, offset, hasMore: offset + limit < data.length },
        });
      }
      if (data) return send(res, 200, { data, stale: false });
      const tx = /^\/v1\/transactions\/(\d+)$/.exec(url.pathname);
      if (tx) {
        const t = txs.find((x) => x.ID === Number(tx[1]));
        return t
          ? send(res, 200, { data: t, stale: false })
          : send(res, 404, { error: 'not_found' });
      }
      const m = /^\/v1\/months\/(\d{4}-\d{2})$/.exec(url.pathname);
      if (m)
        return send(res, 200, {
          data: {
            month: m[1],
            categories: [
              {
                Category: 'Rent',
                CategoryID: 100,
                CategoryGroup: 'Bills',
                CategoryGroupID: 10,
                Assigned: 900000,
                Activity: -900000,
                Available: 0,
              },
              {
                Category: 'Groceries',
                CategoryID: 101,
                CategoryGroup: 'Everyday',
                CategoryGroupID: 11,
                Assigned: 300000,
                Activity: -12500,
                Available: 287500,
              },
            ],
            readyToAssign: {
              mode: 'monthly',
              month: m[1],
              income: 2000000,
              assignments: 1200000,
              readyToAssign: 800000,
            },
          },
          stale: false,
        });
      return send(res, 404, { error: 'not_found' });
    }
    // writes
    const key = req.headers['idempotency-key'];
    appendFileSync(
      join(dir, 'fake-writes.jsonl'),
      `${JSON.stringify({ method: req.method, path: url.pathname, budgetId: budgetParam, key, body: raw ? JSON.parse(raw) : null })}\n`
    );
    if (config.readOnly) return send(res, 403, { error: 'read_only' });
    if (!key || !/^[A-Za-z0-9_-]{16,128}$/.test(key))
      return send(res, 422, { error: 'schema', field: 'Idempotency-Key' });
    if (pendingLeft > 0) {
      pendingLeft -= 1;
      return send(res, 503, { error: 'pending' });
    }
    if (req.method === 'DELETE' && !config.allowDestructive)
      return send(res, 403, { error: 'policy' });
    // the headless's refusals, worded as it words them
    const put = /^\/v1\/months\/[^/]+\/categories\/(\d+)\/assigned$/.exec(url.pathname);
    const body = raw ? JSON.parse(raw) : {};
    if (put && put[1] === '103')
      return send(res, 422, {
        error: 'schema',
        field: 'categoryId',
        message: 'Income is not a budget category (the planning view has no row for it)',
      });
    if (put && body.amount > 5_000_000 && !body.allowOverAssign)
      return send(res, 422, {
        error: 'schema',
        field: 'allowOverAssign',
        message: 'assignment exceeds Ready to Assign',
      });
    if (req.method === 'DELETE' && url.pathname === '/v1/transactions/11')
      return send(res, 200, {
        mutationIds: ['hdl_1'],
        ops: [],
        results: [null],
        deleted: [11, 12],
      });
    return send(res, 200, {
      mutationIds: ['hdl_1'],
      ops: [],
      results:
        url.pathname === '/v1/transfers'
          ? [{ sourceId: 11, destinationId: 12 }]
          : req.method === 'POST'
            ? [{ id: 777 }]
            : [null],
    });
  });
});

server.listen(0, '127.0.0.1', () => {
  const tmp = join(dir, 'api-port.tmp');
  writeFileSync(tmp, `${server.address().port}\n`, { mode: 0o600 });
  renameSync(tmp, join(dir, 'api-port'));
  log('info', 'listening');
});
const stop = () => server.close(() => process.exit(143));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
