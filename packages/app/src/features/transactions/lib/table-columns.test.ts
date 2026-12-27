import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TRANSACTION_TABLE_COLUMNS,
  detailRowCells,
  moveColumn,
  parseTransactionTableColumns,
  sameTransactionTableColumns,
  TRANSACTION_COLUMNS,
  visibleColumnSort,
} from './table-columns';

describe('parseTransactionTableColumns', () => {
  it('shows Memo and Payee without wrapping by default', () => {
    expect(DEFAULT_TRANSACTION_TABLE_COLUMNS).toEqual({
      showMemo: true,
      showPayee: true,
      wrapMemo: false,
      order: TRANSACTION_COLUMNS,
    });
    expect(parseTransactionTableColumns(undefined)).toEqual(DEFAULT_TRANSACTION_TABLE_COLUMNS);
    expect(parseTransactionTableColumns(null)).toEqual(DEFAULT_TRANSACTION_TABLE_COLUMNS);
    expect(parseTransactionTableColumns([])).toEqual(DEFAULT_TRANSACTION_TABLE_COLUMNS);
    expect(parseTransactionTableColumns('x')).toEqual(DEFAULT_TRANSACTION_TABLE_COLUMNS);
  });

  it('reads stored fields and keeps defaults for missing or invalid ones', () => {
    expect(parseTransactionTableColumns({ showMemo: false })).toEqual({
      showMemo: false,
      showPayee: true,
      wrapMemo: false,
      order: TRANSACTION_COLUMNS,
    });
    expect(
      parseTransactionTableColumns({ showPayee: false, wrapMemo: true, showMemo: 'no', extra: 1 })
    ).toEqual({ showMemo: true, showPayee: false, wrapMemo: true, order: TRANSACTION_COLUMNS });
  });

  it('compares every field', () => {
    const a = { showMemo: true, showPayee: false, wrapMemo: true, order: TRANSACTION_COLUMNS };
    expect(sameTransactionTableColumns(a, { ...a })).toBe(true);
    expect(sameTransactionTableColumns(a, { ...a, wrapMemo: false })).toBe(false);
    const order = moveColumn(a.order, 'payee', 'memo');
    expect(sameTransactionTableColumns(a, { ...a, order })).toBe(false);
  });
});

describe('visibleColumnSort', () => {
  const all = DEFAULT_TRANSACTION_TABLE_COLUMNS;

  it('keeps a sort on a visible column', () => {
    expect(visibleColumnSort({ column: 'memo', direction: 'asc' }, all)).toEqual({
      column: 'memo',
      direction: 'asc',
    });
    expect(visibleColumnSort(null, all)).toBeNull();
  });

  it('falls back to the default order when the sorted column is hidden', () => {
    expect(
      visibleColumnSort({ column: 'memo', direction: 'desc' }, { ...all, showMemo: false })
    ).toBeNull();
    expect(
      visibleColumnSort({ column: 'payee', direction: 'asc' }, { ...all, showPayee: false })
    ).toBeNull();
    expect(
      visibleColumnSort({ column: 'amount', direction: 'asc' }, { ...all, showPayee: false })
    ).toEqual({ column: 'amount', direction: 'asc' });
  });
});

describe('column order', () => {
  it('moves a column to where another one is, in both directions', () => {
    const order = ['date', 'memo', 'payee', 'category'] as const;
    expect(moveColumn(order, 'category', 'memo')).toEqual(['date', 'category', 'memo', 'payee']);
    expect(moveColumn(order, 'date', 'payee')).toEqual(['memo', 'payee', 'date', 'category']);
  });

  it('completes a stored order: drops what it does not know, adds what is missing', () => {
    const parse = (order: unknown) => parseTransactionTableColumns({ order }).order;
    expect(parse('payee')).toEqual(TRANSACTION_COLUMNS);
    const order = parse(['payee', 'nope', 'date', 'payee', 'category', 'inflow', 'outflow']);
    // Memo follows Date, Account follows Memo, Label follows Payee, as by default.
    expect(order).toEqual([
      'payee',
      'label',
      'date',
      'memo',
      'account',
      'category',
      'inflow',
      'outflow',
      'exchangeRate',
      'balance',
    ]);
    const all = [...TRANSACTION_COLUMNS].reverse();
    expect(parse(all)).toEqual(all);
  });
});

describe('detailRowCells', () => {
  const cells = (columns: Parameters<typeof detailRowCells>[0]) =>
    detailRowCells(columns).map((cell) => `${cell.kind}:${cell.colSpan}`);

  it('puts the text before the amounts in the default order', () => {
    expect(cells(TRANSACTION_COLUMNS)).toEqual(['text:7', 'inflow:1', 'outflow:1', 'empty:3']);
  });

  it('puts the text in the widest gap when the amounts are moved', () => {
    expect(cells(['outflow', 'date', 'memo', 'inflow', 'category'])).toEqual([
      'empty:1',
      'outflow:1',
      'text:2',
      'inflow:1',
      'empty:2',
    ]);
    expect(cells(['inflow', 'outflow', 'date', 'category'])).toEqual([
      'empty:1',
      'inflow:1',
      'outflow:1',
      'text:3',
    ]);
  });
});
