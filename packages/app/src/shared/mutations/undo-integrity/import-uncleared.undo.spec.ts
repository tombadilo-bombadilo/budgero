import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asMilli } from '@budgero/core/browser';
import { useUndoStore } from '@shared/mutations/UndoStore';
import { createUndoHarness, resetUndoStore, type UndoHarness } from './harness';

const holder = vi.hoisted(() => ({ runtime: undefined as unknown }));
vi.mock('@shared/runtime/global', () => ({ getRuntime: () => holder.runtime }));
vi.mock('@budgero/ops/runtime', () => ({ getRuntime: () => holder.runtime }));

const TABLES = ['transactions', 'accounts'];

/** The ops a file import sends, with "Mark imported transactions as cleared" on or off. */
describe('undoing a file import', () => {
  let h: UndoHarness;

  beforeEach(async () => {
    resetUndoStore();
    h = await createUndoHarness();
    holder.runtime = h.runtime;
  });

  const identity = (index: number) => ({
    index,
    valid: true,
    budgetId: h.budgetId,
    accountId: h.accountId,
    currency: 'USD',
    date: '2026-09-02',
    inflow: 0,
    outflow: 2000,
    payee: 'Shop',
    memo: '',
    fileRowKey: `row-${index}`,
    operationId: `op-${index}`,
  });

  it.each([true, false])('reverts rows, transfers and matches (cleared: %s)', async (cleared) => {
    const savings = await h.services.accounts.createAccount(
      'Savings',
      h.budgetId,
      'savings',
      'USD',
      asMilli(5000)
    );
    const typed = await h.run<number>('transactions.add', {
      budgetId: h.budgetId,
      accountId: h.accountId,
      categoryId: h.categoryId,
      date: '2026-09-01',
      outflow: 1000,
      payee: 'Typed',
      memo: '',
    });
    const before = h.dump(TABLES);
    // Rows the import touched: everything but Savings' opening balance.
    const clearedOf = () =>
      h
        .rows('transactions')
        .filter((row) => ['Typed', 'Shop'].includes(String(row.Payee)) || row.TransferID)
        .map((row) => Boolean(row.Cleared));

    const { beginGroup, endGroup } = useUndoStore.getState();
    beginGroup();
    await h.run('importHistory.match', {
      budgetId: h.budgetId,
      accountId: h.accountId,
      transactionId: typed,
      identity: identity(0),
    });
    if (cleared) {
      await h.run('transactions.setCleared', { budgetId: h.budgetId, ids: [typed], cleared });
    }
    await h.run('transactions.import', {
      budgetId: h.budgetId,
      accountId: h.accountId,
      categoryId: h.categoryId,
      date: '2026-09-02',
      inflow: 0,
      outflow: 2000,
      payee: 'Shop',
      memo: '',
      transferId: '',
      importIdentities: [identity(1)],
      ...(cleared ? {} : { cleared }),
    });
    const leg = { categoryId: 0, date: '2026-09-03', memo: '', payee: 'Move', cleared };
    await h.run('transactions.addTransfer', {
      budgetId: h.budgetId,
      transferId: 'import_run_2',
      source: { ...leg, accountId: h.accountId, inflow: 0, outflow: 3000 },
      destination: { ...leg, accountId: savings.ID, inflow: 3000, outflow: 0 },
    });
    endGroup();
    expect(clearedOf()).toEqual([cleared, cleared, cleared, cleared]);
    const after = h.dump(TABLES);

    await useUndoStore.getState().undo();
    expect(h.dump(TABLES)).toEqual(before);
    await useUndoStore.getState().redo();
    expect(h.dump(TABLES)).toEqual(after);
  });
});
