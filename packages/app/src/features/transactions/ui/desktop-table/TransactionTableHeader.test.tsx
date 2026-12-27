import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransactionSortState } from '@features/transactions/lib/transaction-sort';
import { TRANSACTION_COLUMNS } from '@features/transactions/lib/table-columns';
import { TransactionTableHeader } from './TransactionTableHeader';
import type { ColumnWidths } from './useColumnResize';

const ALL = TRANSACTION_COLUMNS;
const without = (hidden: string) => ALL.filter((column) => column !== hidden);
const widths = new Proxy({} as ColumnWidths, { get: () => 100 });

function renderHeader(sort: TransactionSortState = null, extra = {}) {
  const onSortChange = vi.fn();
  const onResize = vi.fn();
  render(
    <table>
      <TransactionTableHeader
        allPageRowsSelected={false}
        somePageRowsSelected={false}
        onToggleSelectPage={vi.fn()}
        columnWidths={widths}
        onResize={onResize}
        sort={sort}
        onSortChange={onSortChange}
        columns={ALL}
        {...extra}
      />
    </table>
  );
  return { onSortChange, onResize };
}

const header = (name: string) => screen.getByRole('columnheader', { name: new RegExp(name) });
const sortButton = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

describe('TransactionTableHeader sorting', () => {
  afterEach(cleanup);

  it('sorts the clicked column', () => {
    const { onSortChange } = renderHeader();
    fireEvent.click(sortButton('Payee'));
    expect(onSortChange).toHaveBeenCalledWith('payee');
    fireEvent.click(sortButton('Outflow'));
    expect(onSortChange).toHaveBeenLastCalledWith('amount');
    fireEvent.click(sortButton('Status'));
    expect(onSortChange).toHaveBeenLastCalledWith('status');
  });

  it('is keyboard operable with Enter and Space', async () => {
    const user = userEvent.setup();
    const { onSortChange } = renderHeader();
    sortButton('Memo').focus();
    await user.keyboard('{Enter}');
    expect(onSortChange).toHaveBeenCalledWith('memo');
    sortButton('Category').focus();
    await user.keyboard(' ');
    expect(onSortChange).toHaveBeenLastCalledWith('category');
  });

  it('marks only the sorted column with aria-sort', () => {
    renderHeader({ column: 'payee', direction: 'desc' });
    expect(header('Payee')).toHaveAttribute('aria-sort', 'descending');
    expect(header('Date')).not.toHaveAttribute('aria-sort');
    cleanup();
    renderHeader({ column: 'date', direction: 'asc' });
    expect(header('Date')).toHaveAttribute('aria-sort', 'ascending');
    expect(header('Payee')).not.toHaveAttribute('aria-sort');
  });

  it('does not sort the running balance', () => {
    renderHeader();
    expect(header('Balance')).not.toHaveAttribute('aria-sort');
    expect(screen.queryByRole('button', { name: /^Balance/ })).toBeNull();
  });

  it('shows the account column sort only when the column is shown', () => {
    renderHeader(null, { columns: without('account') });
    expect(screen.queryByRole('button', { name: /^Account/ })).toBeNull();
    cleanup();
    const { onSortChange } = renderHeader();
    fireEvent.click(sortButton('Account'));
    expect(onSortChange).toHaveBeenCalledWith('account');
  });

  it('resizing a column never starts a sort', () => {
    const { onSortChange, onResize } = renderHeader();
    const handle = header('Payee').querySelector('[aria-label="Resize column"]')!;
    fireEvent.pointerDown(handle, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 140 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    fireEvent.click(handle);
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(onResize).toHaveBeenCalledWith('payee', 40);
    expect(onResize).toHaveBeenCalledWith('payee', 10);
    expect(onSortChange).not.toHaveBeenCalled();
  });

  it('hides the Memo and Payee columns when they are switched off', () => {
    renderHeader(null, { columns: without('memo') });
    expect(screen.queryByRole('button', { name: /^Memo/ })).toBeNull();
    expect(sortButton('Payee')).toBeInTheDocument();
    cleanup();
    renderHeader(null, { columns: without('payee') });
    expect(screen.queryByRole('button', { name: /^Payee/ })).toBeNull();
    expect(sortButton('Memo')).toBeInTheDocument();
  });
});

describe('TransactionTableHeader column order', () => {
  afterEach(cleanup);
  const shown = () => screen.getAllByRole('columnheader').map((el) => el.textContent);

  it('shows the columns in the given order, between the checkbox and Status', () => {
    renderHeader(null, { columns: ['category', 'date', 'outflow'] });
    expect(shown()).toEqual(['', 'Category', 'Date', 'Outflow', 'Status']);
  });

  it('moves a column with Shift and an arrow key, without sorting', () => {
    const onMoveColumn = vi.fn();
    const { onSortChange } = renderHeader(null, { onMoveColumn });
    fireEvent.keyDown(sortButton('Payee'), { key: 'ArrowLeft', shiftKey: true });
    expect(onMoveColumn).toHaveBeenLastCalledWith('payee', 'account');
    fireEvent.keyDown(sortButton('Payee'), { key: 'ArrowRight', shiftKey: true });
    expect(onMoveColumn).toHaveBeenLastCalledWith('payee', 'label');
    // Already first; Status does not move.
    fireEvent.keyDown(sortButton('Date'), { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(sortButton('Status'), { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(sortButton('Payee'), { key: 'ArrowLeft' });
    expect(onMoveColumn).toHaveBeenCalledTimes(2);
    expect(onSortChange).not.toHaveBeenCalled();
  });
});
