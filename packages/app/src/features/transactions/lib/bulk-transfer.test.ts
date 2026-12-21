import { describe, expect, it } from 'vitest';
import type { Account, GetTransactionsByAccountRow } from '@budgero/core/browser';
import { assignUniqueMatches, getBulkTransferAction } from './bulk-transfer';

const assign = (rows: Record<number, number[]>) =>
  Object.fromEntries(
    assignUniqueMatches(new Map(Object.entries(rows).map(([id, list]) => [Number(id), list])))
  );

describe('assignUniqueMatches', () => {
  it('links a row with one candidate and leaves rows without any out', () => {
    expect(assign({ 1: [10], 2: [] })).toEqual({ 1: 10 });
  });

  it('is ambiguous with more than one candidate', () => {
    expect(assign({ 1: [10, 11] })).toEqual({ 1: null });
  });

  it('never gives one candidate to two rows', () => {
    expect(assign({ 1: [10], 2: [10] })).toEqual({ 1: null, 2: null });
  });

  it('assigns competing rows when only one way is possible', () => {
    expect(assign({ 1: [10, 11, 12], 2: [10], 3: [10, 11] })).toEqual({ 1: 12, 2: 10, 3: 11 });
  });

  it('is ambiguous when two complete pairings exist, or a candidate would be left over', () => {
    expect(assign({ 1: [10, 11], 2: [10, 11] })).toEqual({ 1: null, 2: null });
    expect(assign({ 1: [10], 2: [10, 11, 12] })).toEqual({ 1: null, 2: null });
  });

  it('keeps an ambiguous group from affecting others', () => {
    expect(assign({ 1: [10], 2: [10], 3: [20] })).toEqual({ 1: null, 2: null, 3: 20 });
  });
});

describe('getBulkTransferAction', () => {
  const accounts = [
    { ID: 1, Archived: false },
    { ID: 2, Archived: false },
    { ID: 3, Archived: true },
  ] as Account[];
  const row = (ID: number, extra: Partial<GetTransactionsByAccountRow> = {}) =>
    ({ ID, AccountID: 1, ...extra }) as GetTransactionsByAccountRow;
  const action = (
    selectedTransactions: GetTransactionsByAccountRow[],
    list = accounts,
    fallbackAccountId?: number
  ) => getBulkTransferAction({ selectedTransactions, accounts: list, fallbackAccountId });

  it('offers rows of one account, ineligible ones included', () => {
    expect(action([row(1), row(2, { Reconciled: true }), row(3, { TransferID: 'x' })])).toEqual({
      kind: 'bulk',
      accountId: 1,
      transactionIds: [1, 2, 3],
    });
    const register = [row(1, { AccountID: undefined }), row(2, { AccountID: undefined })];
    expect(action(register, accounts, 2)).toMatchObject({ kind: 'bulk', accountId: 2 });
  });

  it('says so when the selection spans accounts', () => {
    expect(action([row(1), row(2, { AccountID: 2 })])).toEqual({ kind: 'mixed-accounts' });
  });

  it('is not offered for one row, only transfers, or without another active account', () => {
    expect(action([row(1)])).toBeNull();
    expect(action([row(1, { TransferID: 'x' }), row(2, { TransferID: 'x' })])).toBeNull();
    expect(action([row(1), row(2)], [accounts[0], accounts[2]])).toBeNull();
  });
});
