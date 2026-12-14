/**
 * One budget value on both transfer legs (format 9): calls that value a leg
 * of a transfer with a foreign-currency leg go out as format 9, so v1.26
 * devices (which value each leg at its own rate) stop with "update required"
 * instead of ending with other amounts; the same calls on transfers between
 * accounts in the budget currency keep their format. Also checks that the
 * ops leave both legs at one value end to end.
 */
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// The integration test needs the Node database adapter; production uses the browser entry.
// eslint-disable-next-line no-restricted-imports
import { asMilli, NodeSqlJsAdapter, ServiceManager, type Services } from '@budgero/core';
import { mutationFormatVersion } from '@budgero/runtime';
import { executeMutationOp, prepareMutationArgs } from './op-code-registry';

const runtime = vi.hoisted(() => ({ services: undefined as Services | undefined }));
vi.mock('@budgero/ops/runtime', () => ({
  getRuntime: () => ({ services: () => runtime.services }),
}));

const TRANSFER_VALUES = 9;
const DATE = '2026-09-10';

let services: Services;
let budgetId: number;
let checking: number;
let savings: number;
let euro: number;
let transfers: number;
let groceries: number;

async function sentFormat(op: string, args: Record<string, unknown>): Promise<number> {
  return mutationFormatVersion(op, await prepareMutationArgs(op, args));
}

const leg = (accountId: number, inflow: number, outflow: number) => ({
  inflow,
  outflow,
  accountId,
  categoryId: transfers,
  labelId: null,
  date: DATE,
  memo: 'move',
  payee: '',
  exchangeRateOverride: null,
});

const transferArgs = (
  transferId: string,
  from: number,
  sent: number,
  to: number,
  received: number
) => ({
  budgetId,
  transferId,
  source: leg(from, 0, sent),
  destination: leg(to, received, 0),
});

const legsOf = (transferId: string) =>
  services.transactions.getTransactionsByTransferID(transferId).map((row) => ({
    id: row.ID,
    account: row.AccountID,
    value: row.InflowConverted + row.OutflowConverted,
  }));

beforeEach(async () => {
  const manager = new ServiceManager();
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(resolve(process.cwd(), '../core'));
  try {
    await manager.initialize(await NodeSqlJsAdapter.create());
  } finally {
    cwd.mockRestore();
  }
  services = manager.getServices();
  runtime.services = services;
  budgetId = await services.budgets.createBudget({
    name: 'Values',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  await services.currency.saveRate('EUR', 'USD', 1.1, DATE, budgetId);
  const account = async (name: string, type: string, currency: string) =>
    (await services.accounts.createAccount(name, budgetId, type, currency, asMilli(0))).ID;
  checking = await account('Checking', 'checking', 'USD');
  savings = await account('Savings', 'savings', 'USD');
  euro = await account('Euro', 'checking', 'EUR');
  const categories = services.categories.getAllCategories(budgetId);
  transfers = categories.find((category) => category.Name === 'Transfers')!.ID;
  groceries = categories.filter(
    (category) => !['Income', 'Uncategorized', 'Transfers'].includes(category.Name)
  )[0].ID;
});

describe('format of calls that value a transfer leg', () => {
  it('new transfers: format 9 only with a foreign-currency account', async () => {
    expect(
      await sentFormat(
        'transactions.addTransfer',
        transferArgs('a', checking, 25_000, savings, 25_000)
      )
    ).toBeLessThan(TRANSFER_VALUES);
    expect(
      await sentFormat(
        'transactions.addTransfer',
        transferArgs('b', checking, 25_000, euro, 10_000)
      )
    ).toBe(TRANSFER_VALUES);
    expect(
      await sentFormat(
        'transactions.addTransfer',
        transferArgs('c', euro, 10_000, checking, 25_000)
      )
    ).toBe(TRANSFER_VALUES);
  });

  it('a single leg joining a transfer key', async () => {
    const add = (accountId: number, transferId?: string) => ({
      budgetId,
      accountId,
      categoryId: groceries,
      date: DATE,
      memo: 'x',
      inflow: 0,
      outflow: 3_000,
      ...(transferId ? { transferId } : {}),
    });
    expect(await sentFormat('transactions.add', add(euro))).toBeLessThan(TRANSFER_VALUES);
    expect(await sentFormat('transactions.add', add(checking, 'usd-only'))).toBeLessThan(
      TRANSFER_VALUES
    );
    expect(await sentFormat('transactions.add', add(euro, 'into-eur'))).toBe(TRANSFER_VALUES);
    // The first leg is already in a foreign account: the second leg completes that pair.
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(10_000),
      euro,
      transfers,
      budgetId,
      DATE,
      'x',
      'p'
    );
    expect(
      await sentFormat('transactions.add', { ...add(checking, 'p'), inflow: 25_000, outflow: 0 })
    ).toBe(TRANSFER_VALUES);
  });

  it('the transfer rate dialog: always (it only exists for two currencies)', async () => {
    await executeMutationOp(
      'transactions.addTransfer',
      transferArgs('fx', checking, 25_000, euro, 22_060)
    );
    expect(
      await sentFormat('transactions.updateTransferRate', { transferId: 'fx', rate: 0.9 })
    ).toBe(TRANSFER_VALUES);
    expect(
      await sentFormat('transactions.updateTransferAmounts', {
        transferId: 'fx',
        sentAmount: 25_000,
        receivedAmount: 10_000,
      })
    ).toBe(TRANSFER_VALUES);
  });

  it('edits of one leg: only legs of a transfer with a foreign-currency leg', async () => {
    await executeMutationOp(
      'transactions.addTransfer',
      transferArgs('home', checking, 5_000, savings, 5_000)
    );
    await executeMutationOp(
      'transactions.addTransfer',
      transferArgs('fx', checking, 25_000, euro, 22_060)
    );
    const [homeLeg] = legsOf('home');
    const usdLeg = legsOf('fx').find((row) => row.account === checking)!;
    const eurLeg = legsOf('fx').find((row) => row.account === euro)!;
    const edit = (id: number, columnName: string, value: number | string) =>
      sentFormat('transactions.updateColumn', { id, columnName, newValue: value });

    expect(await edit(homeLeg.id, 'OutflowNative', 6_000)).toBeLessThan(TRANSFER_VALUES);
    expect(await edit(usdLeg.id, 'OutflowNative', 30_000)).toBe(TRANSFER_VALUES);
    expect(await edit(eurLeg.id, 'InflowNative', 10_000)).toBe(TRANSFER_VALUES);
    expect(await edit(eurLeg.id, 'ExchangeRate', 1.2)).toBe(TRANSFER_VALUES);
    // A memo edit values nothing.
    expect(await edit(eurLeg.id, 'Memo', 'note')).toBeLessThan(TRANSFER_VALUES);
  });

  it('custom rates: only in a budget that has such a transfer', async () => {
    const custom = {
      budgetId,
      fromCurrency: 'EUR',
      toCurrency: 'USD',
      rate: 1.2,
      startDate: '2026-01-01',
      endDate: null,
    };
    expect(await sentFormat('currency.customRates.add', custom)).toBeLessThan(TRANSFER_VALUES);
    await executeMutationOp(
      'transactions.addTransfer',
      transferArgs('fx', checking, 25_000, euro, 22_060)
    );
    expect(await sentFormat('currency.customRates.add', custom)).toBe(TRANSFER_VALUES);
  });
});

describe('the ops leave both legs at one budget value', () => {
  it('a new transfer, the dialog amounts, the dialog rate and a leg edit', async () => {
    await executeMutationOp(
      'transactions.addTransfer',
      transferArgs('fx', checking, 25_000, euro, 22_060)
    );
    expect(legsOf('fx').map((row) => row.value)).toEqual([25_000, 25_000]);

    await executeMutationOp('transactions.updateTransferAmounts', {
      transferId: 'fx',
      sentAmount: 25_000,
      receivedAmount: 10_000,
    });
    expect(legsOf('fx').map((row) => row.value)).toEqual([25_000, 25_000]);

    await executeMutationOp('transactions.updateTransferRate', { transferId: 'fx', rate: 0.5 });
    expect(legsOf('fx').map((row) => row.value)).toEqual([25_000, 25_000]);

    const eurLeg = legsOf('fx').find((row) => row.account === euro)!;
    await executeMutationOp('transactions.updateColumn', {
      id: eurLeg.id,
      columnName: 'InflowNative',
      newValue: 9_000,
    });
    expect(legsOf('fx').map((row) => row.value)).toEqual([25_000, 25_000]);
  });
});
