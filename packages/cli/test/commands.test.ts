import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run, splitGlobals } from '../src/main.js';
import { makeProfile, memIo, tempHome } from './helpers.js';

const writes = (dir: string) =>
  readFileSync(join(dir, 'fake-writes.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(
      (l) =>
        JSON.parse(l) as {
          method: string;
          path: string;
          budgetId: string | null;
          key: string;
          body: unknown;
        }
    );

describe('argument parsing', () => {
  it('takes global flags anywhere', () => {
    expect(splitGlobals(['tx', 'list', '--json', '-p', 'work'])).toMatchObject({
      rest: ['tx', 'list'],
      profile: 'work',
      json: true,
    });
    expect(splitGlobals(['--profile=home', 'budget'])).toMatchObject({
      rest: ['budget'],
      profile: 'home',
    });
    expect(() => splitGlobals(['-p', '../x', 'budget'])).toThrow(/invalid profile/);
    expect(splitGlobals(['accounts', '--budget', 'Vacation'])).toMatchObject({
      rest: ['accounts'],
      budget: 'Vacation',
    });
    expect(splitGlobals(['-b', '2', 'tx', 'list'])).toMatchObject({
      rest: ['tx', 'list'],
      budget: '2',
    });
    expect(() => splitGlobals(['accounts', '--budget'])).toThrow(/--budget needs/);
  });

  it.each([
    [['nope'], /unknown command/],
    [['tx', 'add', '12.50', 'Lidl'], /--account is required/],
    [['tx', 'add', 'twelve', '--account', 'x'], /invalid amount/],
    [['tx', 'add', '-5', '--account', 'x'], /unknown option|invalid amount/i],
    [['tx', 'edit', 'abc'], /usage: budgero tx edit/],
    [['tx', 'frob'], /unknown tx command/],
    [['move', '10', '--from', 'Fun'], /usage: budgero move/],
    [['assign', '10'], /usage: budgero assign/],
    [['budget', '--month', '2026-13'], /invalid month/],
    [['accounts', '--bogus'], /bogus/],
  ])('%j fails with a usage error', async (argv, msg) => {
    const io = memIo();
    expect(await run(argv, io)).toBe(2);
    expect(io.stderr.join('\n')).toMatch(msg);
  });

  it('prints help and version', async () => {
    const io = memIo();
    expect(await run(['--help'], io)).toBe(0);
    expect(io.stdout[0]).toContain('budgero <command>');
    expect(await run(['--version'], io)).toBe(0);
  });
});

describe('commands against a fake worker', () => {
  let env: ReturnType<typeof tempHome>;
  let dir: string;
  beforeEach(() => {
    env = tempHome();
    dir = makeProfile().dir;
  });
  afterEach(() => env.cleanup());

  it('not connected profile', async () => {
    const io = memIo();
    expect(await run(['budget', '-p', 'other'], io)).toBe(1);
    expect(io.stderr.join('\n')).toMatch(
      /no profile named "other"[\s\S]*budgero connect --profile other/
    );
  });

  it('tx add converts 12.50 to milliunits and resolves names', async () => {
    const io = memIo();
    const code = await run(
      [
        'tx',
        'add',
        '12.50',
        'Lidl',
        '--account',
        'check',
        '--category',
        'Everyday/Groceries',
        '--date',
        '2026-12-06',
      ],
      io
    );
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(io.stdout[0]).toBe('Added outflow 12.50 (id 777).');
    const [w] = writes(dir);
    expect(w).toMatchObject({
      method: 'POST',
      path: '/v1/transactions',
      body: {
        accountId: 1,
        categoryId: 101,
        date: '2026-12-06',
        outflow: 12500,
        payee: 'Lidl',
        memo: '',
      },
    });
    expect(w!.key).toMatch(/^cli_[A-Za-z0-9_-]{24}$/);
    // the one-off worker is stopped and the claim released
    expect(() => readFileSync(join(dir, 'supervisor.json'))).toThrow();
  });

  it('tx edit keeps the direction of the current row for a new amount', async () => {
    expect(await run(['tx', 'edit', '500', '--amount', '2100'], memIo())).toBe(0);
    expect(writes(dir)[0]).toMatchObject({
      method: 'PATCH',
      path: '/v1/transactions/500',
      body: { inflow: 2100000, outflow: 0 },
    });
  });

  it('move and assign send month routes; rta is Ready to Assign', async () => {
    expect(
      await run(['move', '50', '--from', 'Fun', '--to', 'Groceries', '-m', '2026-12'], memIo())
    ).toBe(0);
    expect(
      await run(
        ['assign', '300', '--category', 'Rent', '-m', '2026-12', '--allow-over-assign'],
        memIo()
      )
    ).toBe(0);
    expect(await run(['move', '5', '--from', 'rta', '--to', 'Fun', '-m', '2026-12'], memIo())).toBe(
      0
    );
    const w = writes(dir);
    expect(w[0]).toMatchObject({
      path: '/v1/months/2026-12/move',
      body: { from: 102, to: 101, amount: 50000 },
    });
    expect(w[1]).toMatchObject({
      method: 'PUT',
      path: '/v1/months/2026-12/categories/100/assigned',
      body: { amount: 300000, allowOverAssign: true },
    });
    expect(w[2]).toMatchObject({ body: { from: 'rta', to: 102, amount: 5000 } });
  });

  it('transfer builds both legs and reports both new ids', async () => {
    const io = memIo();
    expect(
      await run(
        ['transfer', '100', '--from', 'Checking', '--to', 'Savings', '-d', '2026-12-06'],
        io
      )
    ).toBe(0);
    expect(io.stdout.join('\n')).toContain('ids 11 and 12');
    expect(writes(dir)[0]).toMatchObject({
      path: '/v1/transfers',
      body: {
        source: { accountId: 1, date: '2026-12-06', outflow: 100000 },
        destination: { accountId: 2, date: '2026-12-06', inflow: 100000 },
      },
    });
  });

  it('delete is refused locally without the deletes right', async () => {
    const io = memIo();
    expect(await run(['tx', 'delete', '500', '--yes'], io)).toBe(1);
    expect(io.stderr.join('\n')).toMatch(/does not allow deletes/);
  });

  it('read-only profile refuses writes before starting a worker', async () => {
    makeProfile('ro', { rights: 'read' });
    const io = memIo();
    expect(await run(['tx', 'add', '1', '--account', 'Checking', '-p', 'ro'], io)).toBe(1);
    expect(io.stderr.join('\n')).toMatch(/read-only/);
  });

  it('budget, accounts and tx list print tables and JSON', async () => {
    let io = memIo();
    expect(await run(['budget', '--month', '2026-12'], io)).toBe(0);
    expect(io.stdout.join('\n')).toMatch(/Ready to Assign: 800\.00/);
    expect(io.stdout.join('\n')).toMatch(/Groceries\s+300\.00\s+-12\.50\s+287\.50/);

    io = memIo();
    expect(await run(['accounts', '--json'], io)).toBe(0);
    const accounts = JSON.parse(io.stdout[0]!);
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toMatchObject({ name: 'Checking', balance: 1234.5, clearedBalance: 1230 });

    io = memIo();
    expect(await run(['tx', 'list', '--json'], io)).toBe(0);
    expect(JSON.parse(io.stdout[0]!)[0]).toMatchObject({ id: 501, amount: -12.5, payee: 'Lidl' });
  });

  it('budgets lists every budget of the space, the default marked', async () => {
    const io = memIo();
    expect(await run(['budgets', '--json'], io)).toBe(0);
    expect(JSON.parse(io.stdout[0]!)).toEqual([
      { id: 1, name: 'Household budget', currency: 'EUR', isDefault: true },
      { id: 2, name: 'Vacation', currency: 'USD', isDefault: false },
    ]);
  });

  it('--budget works in another budget of the space: names resolve inside it', async () => {
    let io = memIo();
    expect(await run(['accounts', '--json', '--budget', 'vac'], io)).toBe(0);
    expect(JSON.parse(io.stdout[0]!).map((a: { name: string }) => a.name)).toEqual(['Travel card']);

    io = memIo();
    expect(
      await run(
        [
          'tx',
          'add',
          '80',
          'Hotel',
          '--account',
          'Travel',
          '--category',
          'Hotels',
          '-d',
          '2026-12-06',
          '--budget',
          'Vacation',
        ],
        io
      )
    ).toBe(0);
    // without --budget the default budget is sent explicitly
    expect(
      await run(['tx', 'add', '1', '--account', 'Checking', '-d', '2026-12-06'], memIo())
    ).toBe(0);
    const [w1, w2] = writes(dir);
    expect(w1).toMatchObject({
      path: '/v1/transactions',
      budgetId: '2',
      body: { accountId: 4, categoryId: 200, outflow: 80000 },
    });
    expect(w2).toMatchObject({ path: '/v1/transactions', budgetId: '1', body: { accountId: 1 } });

    // an account of the default budget is not found in the other one
    io = memIo();
    expect(await run(['tx', 'add', '1', '--account', 'Checking', '--budget', '2'], io)).toBe(2);
    expect(io.stderr.join('\n')).toMatch(/no account named "Checking"/);

    io = memIo();
    expect(await run(['accounts', '--budget', 'Nope'], io)).toBe(2);
    expect(io.stderr.join('\n')).toMatch(/no budget named "Nope"/);
  });

  it('use changes the default budget in config.json and profile.json; status shows it', async () => {
    let io = memIo();
    expect(await run(['use', 'Vacation'], io)).toBe(0);
    expect(io.stdout[0]).toBe('Default budget is now "Vacation" (id 2).');
    expect(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).budgetId).toBe(2);
    expect(JSON.parse(readFileSync(join(dir, 'profile.json'), 'utf8'))).toMatchObject({
      budgetId: 2,
      budgetName: 'Vacation',
    });

    io = memIo();
    expect(await run(['accounts', '--json'], io)).toBe(0);
    expect(JSON.parse(io.stdout[0]!)[0].name).toBe('Travel card');

    io = memIo();
    expect(await run(['status'], io)).toBe(0);
    expect(io.stdout.join('\n')).toMatch(
      /Budget: +Vacation \(default\); also Household budget \(use --budget\)/
    );

    expect(await run(['use', '9'], memIo())).toBe(2);
  });

  it('a worker that halts at start is reported with a hint', async () => {
    writeFileSync(join(dir, 'fake.json'), JSON.stringify({ exitCodes: [1] }));
    const io = memIo();
    expect(await run(['accounts'], io)).toBe(1);
    expect(io.stderr.join('\n')).toMatch(/worker stopped \(exit 1\)/);
  });

  it('serve exits with the reason when the worker halts (a revoked key)', async () => {
    writeFileSync(
      join(dir, 'fake.json'),
      JSON.stringify({ haltAfterMs: 500, haltReason: 'auth_failed' })
    );
    const io = memIo();
    expect(await run(['serve'], io)).toBe(1);
    const err = io.stderr.join('\n');
    expect(err).toMatch(/Live\./);
    expect(err).toMatch(
      /worker stopped: auth_failed[\s\S]*revoked or is invalid: run `budgero connect`/
    );
    // the worker was stopped and the claim released
    expect(() => readFileSync(join(dir, 'supervisor.json'))).toThrow();
  }, 20_000);

  it('status shows how to fix a halted worker', async () => {
    writeFileSync(
      join(dir, 'fake.json'),
      JSON.stringify({ haltAfterMs: 0, haltReason: 'auth_failed' })
    );
    const io = memIo();
    expect(await run(['status'], io)).toBe(0);
    const out = io.stdout.join('\n');
    expect(out).toMatch(/State: +halted \(auth_failed\)/);
    expect(out).toMatch(/Fix: +the access key was revoked/);
  });
});

describe('QA findings in the CLI', () => {
  let env: ReturnType<typeof tempHome>;
  let dir: string;
  beforeEach(() => {
    env = tempHome();
    dir = makeProfile('default', { allowDestructive: true }).dir;
  });
  afterEach(() => env.cleanup());
  const sent = () => (existsSync(join(dir, 'fake-writes.jsonl')) ? writes(dir) : []);

  it('1: an amount finer than the currency is refused before anything is sent', async () => {
    let io = memIo();
    expect(await run(['tx', 'add', '1.005', '--account', 'Checking'], io)).toBe(2);
    expect(io.stderr.join('\n')).toMatch('EUR amounts have at most 2 decimals');
    io = memIo();
    expect(await run(['assign', '0.005', '--category', 'Groceries'], io)).toBe(2);
    expect(io.stderr.join('\n')).toMatch('EUR amounts have at most 2 decimals');
    expect(sent()).toEqual([]);
  });

  it('2: the headless refusal is shown as it words it', async () => {
    const io = memIo();
    expect(await run(['assign', '10', '--category', 'Income'], io)).not.toBe(0);
    expect(io.stderr.join('\n')).toMatch('Income is not a budget category');
  });

  it('6: the over-assign hint names the CLI flag', async () => {
    const io = memIo();
    expect(await run(['assign', '9000', '--category', 'Groceries'], io)).not.toBe(0);
    expect(io.stderr.join('\n')).toMatch('pass --allow-over-assign');
  });

  it('8: impossible dates and since after until are refused', async () => {
    let io = memIo();
    expect(await run(['tx', 'list', '--since', '2026-02-31'], io)).toBe(2);
    expect(io.stderr.join('\n')).toMatch('invalid since date "2026-02-31"');
    io = memIo();
    expect(await run(['tx', 'list', '--since', '2026-03-02', '--until', '2026-03-01'], io)).toBe(2);
    expect(io.stderr.join('\n')).toMatch('is before since');
  });

  it('13: a page shows "Showing X–Y of N"', async () => {
    const io = memIo();
    expect(await run(['tx', 'list', '-n', '1'], io)).toBe(0);
    expect(io.stdout.join('\n')).toMatch('Showing 1–1 of 2. Next: --offset 1');
  });

  it('11: deleting one side of a transfer says the other side went too', async () => {
    const io = memIo();
    expect(await run(['tx', 'delete', '11', '--yes'], io)).toBe(0);
    expect(io.stdout[0]).toBe('Deleted transaction 11 and the other side of its transfer (12).');
  });

  it('10: editing the amount of an unknown transaction names it', async () => {
    const io = memIo();
    expect(await run(['tx', 'edit', '9999', '--amount', '5'], io)).not.toBe(0);
    expect(io.stderr.join('\n')).toMatch('no transaction 9999');
  });

  it('3: budget prints which Ready to Assign mode is on', async () => {
    const io = memIo();
    expect(await run(['budget', '--month', '2026-12'], io)).toBe(0);
    expect(io.stdout.join('\n')).toMatch(
      /Monthly mode \(YNAB-style\): Ready to Assign for 2026-12/
    );
  });

  it('b: account balances are as of today, as the app shows them', async () => {
    const io = memIo();
    expect(await run(['accounts', '--json'], io)).toBe(0);
    const [checking] = JSON.parse(io.stdout[0]!);
    expect(checking).toMatchObject({
      balance: 1234.5,
      clearedBalance: 1230,
      balanceIncludingFuture: 1234.5,
    });
  });
});
