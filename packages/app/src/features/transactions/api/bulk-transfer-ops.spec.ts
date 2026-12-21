import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asMilli, type Account } from '@budgero/core/browser';
import { useUndoStore } from '@shared/mutations/UndoStore';
import {
  createUndoHarness,
  resetUndoStore,
  withoutTimestamps,
  type Row,
  type UndoHarness,
} from '@shared/mutations/undo-integrity/harness';
import {
  summarizeBulkTransfer,
  withoutCreates,
  type BulkSelectionRow,
  type BulkTransferPlan,
} from '@features/transactions/lib/bulk-transfer';
import { loadBulkTransferPlan, runBulkTransfer } from './bulk-transfer-ops';
import type { ConversionRuntime } from './transfer-conversion-ops';

const holder = vi.hoisted(() => ({ runtime: undefined as unknown }));
vi.mock('@shared/runtime/global', () => ({ getRuntime: () => holder.runtime }));
vi.mock('@budgero/ops/runtime', () => ({ getRuntime: () => holder.runtime }));

const TABLES = ['transactions', 'accounts'];

describe('bulk conversion to transfers', () => {
  let h: UndoHarness;
  let savingsId: number;

  const account = (id: number) =>
    h.services.accounts.listAccounts(h.budgetId).find((entry) => entry.ID === id) as Account;
  const balance = (id: number) => Number(account(id).BalanceNative);
  const runtime = () => h.runtime as unknown as ConversionRuntime;
  const categories = () => h.services.categories.getAllCategories(h.budgetId);
  const stored = (id: number) => h.rows('transactions').find((row) => row.ID === id) as Row;
  const dump = () =>
    Object.fromEntries(TABLES.map((table) => [table, withoutTimestamps(h.rows(table))]));

  const add = (accountId: number, args: Record<string, unknown>) =>
    h.run<number>('transactions.add', {
      budgetId: h.budgetId,
      accountId,
      categoryId: h.categoryId,
      date: '2026-09-10',
      inflow: 0,
      outflow: 0,
      memo: '',
      ...args,
    });
  const select = (ids: number[]): BulkSelectionRow[] =>
    ids.map((id) => ({ id, date: '2026-09-10', title: `Row ${id}`, projected: false }));
  const preview = (ids: number[], targetId = savingsId, ownId = h.accountId) =>
    loadBulkTransferPlan({
      runtime: runtime(),
      categories: categories(),
      selected: select(ids),
      ownAccount: account(ownId),
      targetAccount: account(targetId),
    });
  const convert = (plan: BulkTransferPlan) =>
    runBulkTransfer({
      context: {
        runtime: runtime(),
        categories: categories(),
        budgetId: h.budgetId,
        budgetCurrency: 'USD',
      },
      plan,
      selected: select(plan.rows.map((row) => row.id)),
      undoLabel: 'Convert to transfers',
    });
  const results = (plan: BulkTransferPlan) =>
    plan.rows.map(({ result }) => (result.kind === 'skip' ? result.reason : result.kind));

  const createAccount = async (name: string, currency = 'USD', onBudget = true) => {
    const { ID } = await h.services.accounts.createAccount(
      name,
      h.budgetId,
      'savings',
      currency,
      asMilli(0),
      undefined,
      onBudget
    );
    return ID;
  };

  beforeEach(async () => {
    resetUndoStore();
    h = await createUndoHarness();
    holder.runtime = h.runtime;
    savingsId = await createAccount('Savings');
    // A row in each, so both balances are stored (a new account has none yet).
    await add(savingsId, { inflow: 100, date: '2026-01-01' });
  });

  it('converts the 30 round-ups of the request: 2 linked, 27 added, 1 left', async () => {
    // Amounts 0.55, 0.65, … so no two rows compete; the last one brings the total to 60.
    const amounts = Array.from({ length: 29 }, (_, index) => 550 + index * 100);
    amounts.push(60_000 - amounts.reduce((sum, amount) => sum + amount, 0));
    const ids: number[] = [];
    for (const [index, outflow] of amounts.entries()) {
      ids.push(
        await add(h.accountId, {
          outflow,
          memo: `Round-up ${index}`,
          cleared: index % 2 === 0,
          importIdentities: [
            {
              operationId: `bank:${index}`,
              fileRowKey: `bank:${index}`,
              sourceKey: 'bank',
              date: '2026-09-10',
              inflow: 0,
              outflow,
              payee: '',
              memo: `Round-up ${index}`,
              currency: 'USD',
            },
          ],
        })
      );
    }
    const linkedA = await add(savingsId, { inflow: amounts[0], date: '2026-09-11', cleared: true });
    const linkedB = await add(savingsId, { inflow: amounts[1], date: '2026-09-08' });
    await add(savingsId, { inflow: amounts[2], date: '2026-09-10' });
    await add(savingsId, { inflow: amounts[2], date: '2026-09-12' });

    const identities = () => ids.map((id) => h.services.importHistory!.duplicates.identities(id));
    const before = dump();
    const identitiesBefore = identities();
    const checkingBefore = balance(h.accountId);
    const savingsBefore = balance(savingsId);
    expect(checkingBefore).toBe(-60_000);

    const plan = await preview(ids);
    const createdSum = amounts.slice(3).reduce((sum, amount) => sum + amount, 0);
    expect(summarizeBulkTransfer(plan)).toMatchObject({
      link: 2,
      create: 27,
      skip: 1,
      targetChange: createdSum,
    });
    expect(results(plan)[2]).toBe('several-matches');
    // The preview writes nothing.
    expect(dump()).toEqual(before);

    const undoEntries = useUndoStore.getState().past.length;
    expect(await convert(plan)).toMatchObject({ linked: 2, created: 27, changed: 0 });

    expect(balance(h.accountId)).toBe(checkingBefore);
    expect(balance(savingsId)).toBe(savingsBefore + createdSum);
    expect(identities()).toEqual(identitiesBefore);
    for (const [index, id] of ids.entries()) {
      const row = stored(id);
      expect(row).toMatchObject({
        AccountID: h.accountId,
        Date: '2026-09-10',
        OutflowNative: amounts[index],
        Cleared: index % 2 === 0 ? 1 : 0,
      });
      expect(Boolean(row.TransferID)).toBe(index !== 2);
    }
    expect(stored(linkedA)).toMatchObject({
      TransferID: stored(ids[0]).TransferID,
      Date: '2026-09-11',
      Cleared: 1,
    });
    expect(stored(linkedB)).toMatchObject({
      TransferID: stored(ids[1]).TransferID,
      Date: '2026-09-08',
      Cleared: 0,
    });
    const newLeg = h
      .rows('transactions')
      .find((row) => row.TransferID === stored(ids[5]).TransferID && row.ID !== ids[5]);
    expect(newLeg).toMatchObject({ AccountID: savingsId, InflowNative: amounts[5], Cleared: 0 });

    // A second run finds nothing to do.
    const converted = dump();
    const again = await preview(ids);
    expect(summarizeBulkTransfer(again)).toMatchObject({ link: 0, create: 0, skip: 30 });
    expect((await convert(again)).convertedIds).toEqual([]);
    // Confirming the old preview twice neither.
    expect(await convert(plan)).toMatchObject({ changed: 29, convertedIds: [] });
    expect(dump()).toEqual(converted);

    // One undo reverts all of it, one redo brings it back.
    expect(useUndoStore.getState().past).toHaveLength(undoEntries + 1);
    await useUndoStore.getState().undo();
    expect(dump()).toEqual(before);
    expect(identities()).toEqual(identitiesBefore);
    await useUndoStore.getState().redo();
    expect(dump()).toEqual(converted);
    expect(identities()).toEqual(identitiesBefore);
    await useUndoStore.getState().undo();
    expect(dump()).toEqual(before);
  });

  it('converts inflows too: the other account goes down', async () => {
    const matched = await add(h.accountId, { inflow: 5000 });
    const alone = await add(h.accountId, { inflow: 7000 });
    const outflow = await add(savingsId, { outflow: 5000 });
    // Same amount but the same direction: no match for the inflow of 7.
    await add(savingsId, { inflow: 7000 });

    const plan = await preview([matched, alone]);
    expect(results(plan)).toEqual(['link', 'create']);
    expect(summarizeBulkTransfer(plan).targetChange).toBe(-7000);
    const before = balance(savingsId);
    await convert(plan);
    expect(balance(savingsId)).toBe(before - 7000);
    expect(stored(outflow).TransferID).toBe(stored(matched).TransferID);
  });

  it('only links when adding is switched off', async () => {
    const matched = await add(h.accountId, { outflow: 5000 });
    const alone = await add(h.accountId, { outflow: 7000 });
    await add(savingsId, { inflow: 5000 });
    const plan = withoutCreates(await preview([matched, alone]));
    expect(results(plan)).toEqual(['link', 'no-match']);
    const before = h.rows('transactions').length;
    expect(await convert(plan)).toMatchObject({ linked: 1, created: 0, changed: 0 });
    expect(h.rows('transactions')).toHaveLength(before);
    expect(stored(alone).TransferID || null).toBeNull();
  });

  it('skips ineligible rows and shared or locked matches with a reason', async () => {
    const reconciled = await add(h.accountId, { outflow: 1000 });
    h.adapter.prepare('UPDATE transactions SET Reconciled = 1 WHERE ID = ?').run(reconciled);
    const split = await add(h.accountId, {
      outflow: 2000,
      splits: [
        { categoryId: h.categoryId, inflow: 0, outflow: 1500 },
        { categoryId: h.categoryId, inflow: 0, outflow: 500 },
      ],
    });
    const zero = await add(h.accountId, {});
    const first = await add(h.accountId, { outflow: 3000 });
    const second = await add(h.accountId, { outflow: 3000, date: '2026-09-11' });
    await add(savingsId, { inflow: 3000 });
    const inBank = await add(h.accountId, { outflow: 4000 });
    const bankRow = await add(savingsId, { inflow: 4000 });
    h.adapter.prepare('UPDATE transactions SET Reconciled = 1 WHERE ID = ?').run(bankRow);
    const far = await add(h.accountId, { outflow: 6000 });
    await add(savingsId, { inflow: 6000, date: '2026-09-25' });
    const cent = await add(h.accountId, { outflow: 8000 });
    await add(savingsId, { inflow: 8010 });

    const plan = await preview([
      reconciled,
      split,
      zero,
      first,
      second,
      inBank,
      far,
      cent,
      999_999,
    ]);
    expect(results(plan)).toEqual([
      'reconciled',
      'split',
      'no-amount',
      'shared-match',
      'shared-match',
      'locked-match',
      'create',
      'create',
      'gone',
    ]);
  });

  it('leaves rows that changed after the preview and converts the rest', async () => {
    const untouched = await add(h.accountId, { outflow: 1000 });
    const removed = await add(h.accountId, { outflow: 2000 });
    const nowMatched = await add(h.accountId, { outflow: 3000 });
    const plan = await preview([untouched, removed, nowMatched]);
    expect(results(plan)).toEqual(['create', 'create', 'create']);

    await h.run('transactions.delete', { id: removed });
    // The bank sync of the other account brings in the real other side meanwhile.
    await add(savingsId, { inflow: 3000 });
    const before = balance(savingsId);
    expect(await convert(plan)).toMatchObject({
      created: 1,
      changed: 2,
      convertedIds: [untouched],
    });
    expect(balance(savingsId)).toBe(before + 1000);
  });

  it('undoes everything when a write fails half-way', async () => {
    const ids = [
      await add(h.accountId, { outflow: 1000 }),
      await add(h.accountId, { outflow: 2000 }),
    ];
    const plan = await preview(ids);
    const before = dump();
    const router = h.runtime.mutationsRouter();
    let transfers = 0;
    const failing = {
      ...h.runtime,
      mutationsRouter: () => ({
        execute: (spec: Parameters<typeof router.execute>[0]) => {
          if (spec.op === 'transactions.addTransfer' && (transfers += 1) === 2) {
            return Promise.reject(new Error('disk full'));
          }
          return router.execute(spec);
        },
      }),
    };
    await expect(
      runBulkTransfer({
        context: {
          runtime: failing as unknown as ConversionRuntime,
          categories: categories(),
          budgetId: h.budgetId,
          budgetCurrency: 'USD',
        },
        plan,
        selected: select(ids),
        undoLabel: 'Convert to transfers',
      })
    ).rejects.toThrow('disk full');
    expect(dump()).toEqual(before);
  });

  it('keeps the category of a transfer to an off-budget account', async () => {
    const brokerage = await createAccount('Brokerage', 'USD', false);
    const id = await add(h.accountId, { outflow: 9000 });
    const plan = await preview([id], brokerage);
    expect(summarizeBulkTransfer(plan).replacedCategories).toBe(0);
    await convert(plan);
    expect(stored(id).CategoryID).toBe(h.categoryId);
    expect(summarizeBulkTransfer(await preview([await add(h.accountId, { outflow: 1 })]))).toEqual(
      expect.objectContaining({ replacedCategories: 1 })
    );
  });

  it('gives both sides one budget value across currencies, and skips without a rate', async () => {
    const euro = await createAccount('Euro', 'EUR');
    const unlinked = await add(h.accountId, { outflow: 11_000 });
    const linked = await add(h.accountId, { outflow: 55_000 });
    expect(results(await preview([unlinked, linked], euro))).toEqual(['no-rate', 'no-rate']);

    await h.services.currency.saveManualRate('EUR', 'USD', 1.1, h.budgetId);
    const rate = vi
      .spyOn(h.services.currency, 'resolveRate')
      .mockImplementation(async (from) => (from === 'EUR' ? 1.1 : 1 / 1.1));
    // The bank paid a little less than the market rate (within the 3% of a manual link).
    const received = await add(euro, { inflow: 49_500 });
    const plan = await preview([unlinked, linked], euro);
    expect(results(plan)).toEqual(['create', 'link']);
    expect(summarizeBulkTransfer(plan).targetChange).toBe(10_000);
    await convert(plan);
    for (const id of [unlinked, linked]) {
      const legs = h
        .rows('transactions')
        .filter((row) => row.TransferID === stored(id).TransferID)
        .map((row) => Number(row.InflowConverted) + Number(row.OutflowConverted));
      expect(legs).toHaveLength(2);
      expect(legs[0]).toBe(legs[1]);
    }
    expect(stored(received)).toMatchObject({ InflowNative: 49_500, InflowConverted: 55_000 });
    rate.mockRestore();
  });

  it('stays responsive on a large batch', async () => {
    const ids: number[] = [];
    for (let index = 0; index < 150; index += 1) {
      ids.push(await add(h.accountId, { outflow: 1000 + index }));
    }
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 0);
    const outcome = await convert(await preview(ids));
    clearInterval(timer);
    expect(outcome.created).toBe(150);
    expect(ticks).toBeGreaterThan(3);
    // Undo and redo run without a pause, so they must not take a step per row.
    const entry = useUndoStore.getState().past.at(-1);
    expect(entry?.undo.map(({ op }) => op)).toEqual([
      'transactions.deleteBatch',
      'transactions.restore',
    ]);
    expect(entry?.redo).toHaveLength(2);
  });
});
