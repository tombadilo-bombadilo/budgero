/**
 * New rows in a Cash account start cleared, on every way a transaction is
 * added; a second device that replays the same args ends up with the same rows.
 */
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// The integration test needs the Node database adapter; production uses the browser entry.
// eslint-disable-next-line no-restricted-imports
import { asMilli, NodeSqlJsAdapter, ServiceManager, type Services } from '@budgero/core';
import { BASE_MUTATION_FORMAT_VERSION, mutationFormatVersion } from '@budgero/runtime';
import { executeMutationOp, prepareMutationArgs } from './op-code-registry';

const runtime = vi.hoisted(() => ({ services: undefined as Services | undefined }));
vi.mock('@budgero/ops/runtime', () => ({
  getRuntime: () => ({ services: () => runtime.services }),
}));

type Args = Record<string, unknown>;
interface Device {
  services: Services;
  budgetId: number;
  checking: number;
  wallet: number;
  groceries: number;
}

async function createDevice(): Promise<Device> {
  const manager = new ServiceManager();
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(resolve(process.cwd(), '../core'));
  try {
    await manager.initialize(await NodeSqlJsAdapter.create());
  } finally {
    cwd.mockRestore();
  }
  const services = manager.getServices();
  const budgetId = await services.budgets.createBudget({
    name: 'Cash',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  const account = async (name: string, type: string) =>
    (await services.accounts.createAccount(name, budgetId, type, 'USD', asMilli(0))).ID;
  return {
    services,
    budgetId,
    checking: await account('Checking', 'Checking'),
    wallet: await account('Wallet', 'Cash'),
    groceries: services.categories
      .getAllCategories(budgetId)
      .filter((c) => !['Income', 'Uncategorized', 'Transfers'].includes(c.Name))[0].ID,
  };
}

let here: Device;
let other: Device;

const rows = (device: Device) =>
  [device.checking, device.wallet].map((accountId) =>
    device.services.transactions
      .getTransactionsByAccount(accountId)
      .map((row) => ({ ID: row.ID, Cleared: Boolean(row.Cleared) }))
      .sort((a, b) => a.ID - b.ID)
  );
const cleared = (id: number) => Boolean(here.services.transactions.getTransactionByID(id).Cleared);

/** Runs the op here and replays exactly the prepared args on the other device. */
async function run<T>(op: string, args: Args): Promise<{ result: T; format: number }> {
  runtime.services = here.services;
  const prepared = await prepareMutationArgs(op, args);
  const format = mutationFormatVersion(op, prepared);
  const result = (await executeMutationOp(op, prepared)) as T;
  runtime.services = other.services;
  await executeMutationOp(op, prepared);
  runtime.services = here.services;
  expect(rows(other)).toEqual(rows(here));
  return { result, format };
}

const add = (accountId: number, extra: Args = {}): Args => ({
  budgetId: here.budgetId,
  accountId,
  categoryId: here.groceries,
  date: '2026-09-10',
  memo: '',
  payee: 'Market',
  inflow: 0,
  outflow: 5000,
  ...extra,
});
const toWallet = () => [
  { categoryId: here.groceries, inflow: 0, outflow: 2000 },
  { transferAccountId: here.wallet, inflow: 0, outflow: 3000 },
];
const mirrorOf = (id: number) => here.services.splits.getSplitMirrorTransactionIds(id)[0];

beforeEach(async () => {
  here = await createDevice();
  other = await createDevice();
  runtime.services = here.services;
});

describe('new rows in a Cash account', () => {
  it('start cleared, unless the call says otherwise', async () => {
    const plain = await run<number>('transactions.add', add(here.wallet));
    expect(cleared(plain.result)).toBe(true);
    expect(plain.format).toBe(BASE_MUTATION_FORMAT_VERSION);
    const off = await run<number>('transactions.add', add(here.wallet, { cleared: false }));
    expect(cleared(off.result)).toBe(false);
    const bank = await run<number>('transactions.add', add(here.checking));
    expect(cleared(bank.result)).toBe(false);
  });

  it('clears only the cash leg of a transfer', async () => {
    const leg = (accountId: number, inflow: number, outflow: number) => ({
      ...add(accountId, { inflow, outflow }),
    });
    const { result } = await run<{ sourceId: number; destinationId: number }>(
      'transactions.addTransfer',
      {
        budgetId: here.budgetId,
        transferId: 'atm',
        source: leg(here.checking, 0, 5000),
        destination: leg(here.wallet, 5000, 0),
      }
    );
    expect(cleared(result.sourceId)).toBe(false);
    expect(cleared(result.destinationId)).toBe(true);
  });

  it('clears the cash side of a split transfer, once', async () => {
    const { result: id, format } = await run<number>(
      'transactions.add',
      add(here.checking, { categoryId: null, splits: toWallet() })
    );
    expect(format).toBe(10);
    expect(cleared(id)).toBe(false);
    expect(cleared(mirrorOf(id))).toBe(true);

    // Marked uncleared by hand: saving the lines again leaves it alone.
    await run('transactions.setCleared', { ids: [mirrorOf(id)], cleared: false });
    const lines = here.services.splits.getSplits(id);
    await run('transactions.saveSplits', { transactionId: id, splits: lines });
    expect(cleared(mirrorOf(id))).toBe(false);
  });

  it('clears a mirror that a split save adds', async () => {
    const { result: id } = await run<number>('transactions.add', add(here.checking));
    await run('transactions.upsertSplits', {
      transactionId: id,
      splits: [
        { category_id: here.groceries, outflow: 2000, outflow_original: 2000 },
        { transfer_account_id: here.wallet, outflow: 3000, outflow_original: 3000 },
      ],
    });
    expect(cleared(mirrorOf(id))).toBe(true);
    expect(cleared(id)).toBe(false);
  });

  it('clears copies in a Cash account', async () => {
    const wallet = await run<number>('transactions.add', add(here.wallet, { cleared: false }));
    const bank = await run<number>('transactions.add', add(here.checking));
    const { result } = await run<{ created: number[] }>('transactions.duplicate', {
      ids: [wallet.result, bank.result],
    });
    expect(result.created.map(cleared)).toEqual([true, false]);
    const plain = await run('transactions.duplicate', { ids: [bank.result] });
    expect(plain.format).toBe(BASE_MUTATION_FORMAT_VERSION);
  });

  it('clears posted recurring transactions', async () => {
    const template = (device: Device, extra: Args) =>
      device.services.recurring!.createRecurringTransaction({
        budgetId: device.budgetId,
        accountId: device.wallet,
        categoryId: device.groceries,
        name: 'Lunch',
        amount: asMilli(5000),
        direction: 'outflow',
        schedule: { startDate: '2026-09-10', intervalUnit: 'month', intervalCount: 1 },
        ...extra,
      } as never);
    const [mine] = await Promise.all([template(here, {}), template(other, {})]);
    const { result, format } = await run<{ transactionId: number }>('recurring.markReady', {
      options: { recurringTransactionId: mine.id, dueDate: '2026-09-10' },
    });
    expect(cleared(result.transactionId)).toBe(true);
    expect(format).toBe(10);
  });

  it('clears the opening balance of a new Cash account', async () => {
    const create = (type: string) =>
      run<{ ID: number }>('accounts.create', {
        budgetId: here.budgetId,
        name: `New ${type}`,
        type,
        currency: 'USD',
        balance: 20_000,
        onBudget: true,
        initialBalanceDate: '2026-09-01',
      });
    const opening = (id: number) =>
      here.services.transactions.getTransactionsByAccount(id).map((row) => Boolean(row.Cleared));
    expect(opening((await create('Cash')).result.ID)).toEqual([true]);
    expect(opening((await create('Checking')).result.ID)).toEqual([false]);
  });
});
