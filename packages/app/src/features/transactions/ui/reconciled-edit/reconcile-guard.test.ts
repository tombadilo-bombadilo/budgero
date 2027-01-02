import { parseISO } from 'date-fns';
import { describe, expect, it } from 'vitest';
import {
  accountsChangedByEdits,
  addChanges,
  isReconcileStale,
  reconciledThrough,
  type GuardAccount,
} from './reconcile-guard';

// Local noon, so the local day is the same in every time zone the tests run in.
const reconciledOn = (day: string) => parseISO(`${day}T12:00:00`).toISOString();

const accounts: Record<number, GuardAccount> = {
  1: { ID: 1, Name: 'Checking', BudgetID: 7, ReconciledAt: reconciledOn('2026-06-10') },
  2: { ID: 2, Name: 'Savings', BudgetID: 7, ReconciledAt: reconciledOn('2026-06-01') },
  3: { ID: 3, Name: 'Cash', BudgetID: 7, ReconciledAt: null },
};
const accountOf = (id: number) => accounts[id] ?? null;
const affected = (...changes: Parameters<typeof accountsChangedByEdits>[0]) =>
  accountsChangedByEdits(changes, accountOf);

const locked = { ID: 100, AccountID: 1, Date: '2026-06-05', Reconciled: true };
const open = { ID: 101, AccountID: 1, Date: '2026-06-12', Reconciled: false };

describe('which edits change a reconciled balance', () => {
  it('reads the reconcile day from ReconciledAt (local day)', () => {
    expect(reconciledThrough(reconciledOn('2026-06-10'))).toBe('2026-06-10');
    expect(reconciledThrough(null)).toBeNull();
    expect(reconciledThrough('not a date')).toBeNull();
  });

  it('an add counts only before the reconcile day of a reconciled account', () => {
    expect(affected({ kind: 'add', accountId: 1, date: '2026-06-09' })).toEqual([1]);
    expect(affected({ kind: 'add', accountId: 1, date: '2026-06-10' })).toEqual([]);
    expect(affected({ kind: 'add', accountId: 1, date: '2026-07-01' })).toEqual([]);
    expect(affected({ kind: 'add', accountId: 3, date: '2020-01-01' })).toEqual([]);
  });

  it('a delete counts only for a reconciled row', () => {
    expect(affected({ kind: 'remove', row: locked })).toEqual([1]);
    expect(affected({ kind: 'remove', row: { ...open, Date: '2026-06-01' } })).toEqual([]);
  });

  it('a date move counts for any day change on a reconciled row, or an open row moved before the reconcile day', () => {
    // A reconciled row moved after the reconcile day.
    expect(affected({ kind: 'date', row: locked, date: '2026-06-11' })).toEqual([1]);
    // A reconciled row moved to another day within the reconciled period.
    expect(affected({ kind: 'date', row: locked, date: '2026-06-02' })).toEqual([1]);
    // Same day (e.g. time change only): no confirmation.
    expect(affected({ kind: 'date', row: locked, date: '2026-06-05T18:00:00' })).toEqual([]);
    // An open row moved before the reconcile day.
    expect(affected({ kind: 'date', row: open, date: '2026-06-03' })).toEqual([1]);
    expect(affected({ kind: 'date', row: open, date: '2026-06-20' })).toEqual([]);
    // An open row already before it (an outstanding item) moving within the period.
    expect(
      affected({ kind: 'date', row: { ...open, Date: '2026-06-02' }, date: '2026-06-04' })
    ).toEqual([]);
  });

  it('an account move counts for a reconciled row (both accounts) or a row dated before the target reconcile', () => {
    expect(affected({ kind: 'account', row: locked, accountId: 3 })).toEqual([1, 3]);
    expect(
      affected({ kind: 'account', row: { ...open, Date: '2026-05-20' }, accountId: 2 })
    ).toEqual([2]);
    expect(affected({ kind: 'account', row: open, accountId: 2 })).toEqual([]);
    expect(affected({ kind: 'account', row: locked, accountId: 1 })).toEqual([]);
  });

  it('lists each account once', () => {
    expect(
      affected(
        { kind: 'remove', row: locked },
        { kind: 'remove', row: { ...locked, ID: 102 } },
        { kind: 'add', accountId: 2, date: '2026-05-01' }
      )
    ).toEqual([1, 2]);
  });

  it('an add form creates rows in the account, a transfer target and split transfer lines', () => {
    const date = new Date(2026, 5, 3);
    expect(
      addChanges({ date, accountId: 1, transferAccountId: 2, splitTransferAccountIds: [3, null] })
    ).toEqual([
      { kind: 'add', accountId: 1, date: '2026-06-03' },
      { kind: 'add', accountId: 2, date: '2026-06-03' },
      { kind: 'add', accountId: 3, date: '2026-06-03' },
    ]);
    expect(addChanges({ date: null, accountId: Number.NaN })).toEqual([]);
  });

  it('a stale mark belongs to the reconcile it was made after', () => {
    const at = reconciledOn('2026-06-10');
    expect(isReconcileStale({ ID: 1, ReconciledAt: at }, { '1': at })).toBe(true);
    // Reconciled again since: the mark is old.
    expect(isReconcileStale({ ID: 1, ReconciledAt: reconciledOn('2026-06-20') }, { '1': at })).toBe(
      false
    );
    expect(isReconcileStale({ ID: 2, ReconciledAt: at }, { '1': at })).toBe(false);
    expect(isReconcileStale({ ID: 1, ReconciledAt: at }, undefined)).toBe(false);
  });
});
