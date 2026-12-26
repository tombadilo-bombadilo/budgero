import type { TransactionSortState } from './transaction-sort';

/**
 * The register columns the user can move, in their default order. The selection
 * checkbox always comes first and Status always comes last.
 */
export const TRANSACTION_COLUMNS = [
  'date',
  'memo',
  'account',
  'payee',
  'label',
  'category',
  'inflow',
  'outflow',
  'exchangeRate',
  'balance',
] as const;

/** The selection checkbox and Status, which always show at the two ends. */
export const FIXED_COLUMN_COUNT = 2;

export type TransactionColumnId = (typeof TRANSACTION_COLUMNS)[number];

/**
 * Desktop register display options: hide the Memo or Payee column, set the
 * column order, and let the memo wrap onto several lines. A personal display choice, synced per
 * user (synced state, user scope) under TRANSACTION_TABLE_COLUMNS_KEY. Each
 * field is merged on its own, so two devices changing different fields both
 * keep theirs. Missing fields read as the defaults.
 */
export const TRANSACTION_TABLE_COLUMNS_KEY = 'transactionTableColumns';

export interface TransactionTableColumns {
  /** Show the Memo column. */
  showMemo: boolean;
  /** Show the Payee column. */
  showPayee: boolean;
  /** Wrap long memos onto several lines (rows grow) instead of cutting them off. */
  wrapMemo: boolean;
  /** Every movable column, hidden ones too, so a column comes back where it was. */
  order: readonly TransactionColumnId[];
}

export const DEFAULT_TRANSACTION_TABLE_COLUMNS: TransactionTableColumns = {
  showMemo: true,
  showPayee: true,
  wrapMemo: false,
  order: TRANSACTION_COLUMNS,
};

const FLAGS = ['showMemo', 'showPayee', 'wrapMemo'] as const;

/**
 * A stored order made complete: unknown and repeated entries are dropped, and
 * a column it doesn't know yet goes after the one it follows by default.
 */
function parseColumnOrder(value: unknown): readonly TransactionColumnId[] {
  if (!Array.isArray(value)) return TRANSACTION_COLUMNS;
  const order = TRANSACTION_COLUMNS.filter((column) => value.includes(column)).sort(
    (a, b) => value.indexOf(a) - value.indexOf(b)
  );
  TRANSACTION_COLUMNS.forEach((column, index) => {
    if (order.includes(column)) return;
    order.splice(index === 0 ? 0 : order.indexOf(TRANSACTION_COLUMNS[index - 1]) + 1, 0, column);
  });
  return order;
}

export function sameColumnOrder(
  a: readonly TransactionColumnId[],
  b: readonly TransactionColumnId[]
): boolean {
  return a.length === b.length && a.every((column, index) => column === b[index]);
}

/** The order with `column` moved to where `target` is; columns between them shift over. */
export function moveColumn(
  order: readonly TransactionColumnId[],
  column: TransactionColumnId,
  target: TransactionColumnId
): TransactionColumnId[] {
  const from = order.indexOf(column);
  const to = order.indexOf(target);
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, column);
  return next;
}

export function parseTransactionTableColumns(value: unknown): TransactionTableColumns {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return DEFAULT_TRANSACTION_TABLE_COLUMNS;
  }
  const raw = value as Partial<Record<keyof TransactionTableColumns, unknown>>;
  const parsed = { ...DEFAULT_TRANSACTION_TABLE_COLUMNS, order: parseColumnOrder(raw.order) };
  for (const field of FLAGS) {
    const stored = raw[field];
    if (typeof stored === 'boolean') parsed[field] = stored;
  }
  return parsed;
}

export function sameTransactionTableColumns(
  a: TransactionTableColumns,
  b: TransactionTableColumns
): boolean {
  return FLAGS.every((field) => a[field] === b[field]) && sameColumnOrder(a.order, b.order);
}

/**
 * The sort the desktop table applies: a sort on a hidden column falls back to
 * the default order (nothing on screen would explain the order). The stored
 * sort is kept, so showing the column again brings it back.
 */
export function visibleColumnSort(
  sort: TransactionSortState,
  columns: TransactionTableColumns
): TransactionSortState {
  if (!sort) return sort;
  if (sort.column === 'memo' && !columns.showMemo) return null;
  if (sort.column === 'payee' && !columns.showPayee) return null;
  return sort;
}

export interface DetailRowCell {
  kind: 'text' | 'inflow' | 'outflow' | 'empty';
  colSpan: number;
}

/**
 * Cells for a line under a register row that holds a text and amounts (split
 * totals, the other currency's amount): each amount sits under its own column,
 * and the text gets the widest gap the column order leaves.
 */
export function detailRowCells(columns: readonly TransactionColumnId[]): DetailRowCell[] {
  const cells: DetailRowCell[] = [];
  for (const column of ['checkbox', ...columns, 'status'] as const) {
    const last = cells.at(-1);
    if (column === 'inflow' || column === 'outflow') cells.push({ kind: column, colSpan: 1 });
    else if (last?.kind === 'empty') last.colSpan += 1;
    else cells.push({ kind: 'empty', colSpan: 1 });
  }
  const gaps = cells.filter((cell) => cell.kind === 'empty');
  const widest = Math.max(...gaps.map((cell) => cell.colSpan));
  gaps.find((cell) => cell.colSpan === widest)!.kind = 'text';
  return cells;
}
