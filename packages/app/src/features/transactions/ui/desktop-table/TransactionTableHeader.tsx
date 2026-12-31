import { useLingui } from '@lingui/react/macro';
import React from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { TableHead, TableHeader, TableRow } from '@shared/ui/table';
import { restrictToHorizontalAxis } from '@shared/lib/dnd-modifiers';
import { cn } from '@shared/lib/utils';
import { TransactionSelectionCheckbox } from '@features/transactions/ui/TransactionSelectionCheckbox';
import type { TransactionColumnId } from '@features/transactions/lib/table-columns';
import type {
  TransactionSortColumn,
  TransactionSortState,
} from '@features/transactions/lib/transaction-sort';
import { ResizeHandle } from './ResizeHandle';
import type { ColumnWidths } from './useColumnResize';

type Align = 'left' | 'right' | 'center';

/** What a column's header sorts by; columns without an entry don't sort. */
const COLUMN_SORT: Partial<Record<TransactionColumnId, TransactionSortColumn>> = {
  date: 'date',
  memo: 'memo',
  account: 'account',
  payee: 'payee',
  label: 'label',
  category: 'category',
  inflow: 'amount',
  outflow: 'amount',
};

const RIGHT_ALIGNED = new Set<TransactionColumnId>([
  'inflow',
  'outflow',
  'exchangeRate',
  'balance',
]);

interface TransactionTableHeaderProps {
  /** The movable columns to show, in order. */
  columns: readonly TransactionColumnId[];
  /** A header was dragged (or moved with Shift+arrow) to where `target` is. */
  onMoveColumn?: (column: TransactionColumnId, target: TransactionColumnId) => void;
  allPageRowsSelected: boolean;
  somePageRowsSelected: boolean;
  onToggleSelectPage: (checked: boolean) => void;
  columnWidths: ColumnWidths;
  onResize: (column: keyof ColumnWidths, delta: number) => void;
  /** Active sort; null = default (date) order. */
  sort?: TransactionSortState;
  /** A sortable header was clicked (or activated with Enter/Space). */
  onSortChange?: (column: TransactionSortColumn) => void;
}

interface SortButtonProps {
  label: string;
  sortColumn: TransactionSortColumn;
  sort: TransactionSortState;
  onSortChange?: (column: TransactionSortColumn) => void;
  align: Align;
  movable?: boolean;
}

function ariaSort(sort: TransactionSortState, column: TransactionSortColumn | undefined) {
  if (!sort || sort.column !== column) return undefined;
  return sort.direction === 'asc' ? 'ascending' : 'descending';
}

/**
 * Sorts the header's column. A button beside the resize handle (not around
 * it), so dragging or keyboard-resizing a column never starts a sort.
 */
function SortButton({ label, sortColumn, sort, onSortChange, align, movable }: SortButtonProps) {
  const { t } = useLingui();
  const active = sort?.column === sortColumn ? sort.direction : null;
  const Arrow = active === 'desc' ? ArrowDown : ArrowUp;
  const hint =
    active === 'asc'
      ? t`Sorted ascending. Click to sort descending.`
      : active === 'desc'
        ? t`Sorted descending. Click to go back to date order.`
        : t`Click to sort by this column.`;
  const moveHint = t`Drag to move the column, or press Shift+Left or Shift+Right.`;

  return (
    <button
      type="button"
      onClick={() => onSortChange?.(sortColumn)}
      title={movable ? `${hint} ${moveHint}` : hint}
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-sm font-medium hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        align === 'right' && 'flex-row-reverse'
      )}
    >
      <span className="truncate">{label}</span>
      <Arrow
        aria-hidden="true"
        className={cn(
          'h-3.5 w-3.5 shrink-0 transition-opacity',
          active ? 'opacity-100' : 'opacity-0 group-hover:opacity-40'
        )}
      />
    </button>
  );
}

interface MovableHeadProps {
  column: TransactionColumnId;
  label: string;
  width: number;
  movable: boolean;
  sort: TransactionSortState;
  onSortChange?: (column: TransactionSortColumn) => void;
  onResize: (column: keyof ColumnWidths, delta: number) => void;
}

/** A column header that sorts, resizes and can be dragged to another place. */
function MovableHead({
  column,
  label,
  width,
  movable,
  sort,
  onSortChange,
  onResize,
}: MovableHeadProps) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: column,
    disabled: !movable,
  });
  const align = RIGHT_ALIGNED.has(column) ? 'right' : 'left';
  const sortColumn = COLUMN_SORT[column];

  return (
    <TableHead
      ref={setNodeRef}
      data-column={column}
      style={{
        width,
        transform: transform ? `translate3d(${transform.x}px, 0, 0)` : undefined,
        transition,
      }}
      aria-sort={ariaSort(sort, sortColumn)}
      className={cn(
        'relative group',
        align === 'right' && 'text-right',
        movable && 'cursor-grab touch-manipulation select-none active:cursor-grabbing',
        isDragging && 'z-10 bg-muted shadow-md'
      )}
      {...listeners}
    >
      {sortColumn ? (
        <SortButton
          label={label}
          sortColumn={sortColumn}
          sort={sort}
          onSortChange={onSortChange}
          align={align}
          movable={movable}
        />
      ) : (
        label
      )}
      <ResizeHandle column={column} onResize={onResize} />
    </TableHead>
  );
}

export const TransactionTableHeader = React.memo(function TransactionTableHeader({
  columns,
  onMoveColumn,
  allPageRowsSelected,
  somePageRowsSelected,
  onToggleSelectPage,
  columnWidths,
  onResize,
  sort = null,
  onSortChange,
}: TransactionTableHeaderProps) {
  const { t } = useLingui();
  const rowRef = React.useRef<HTMLTableRowElement>(null);
  // Moving a header in the page drops its focus: give it back for the next key press.
  const refocusRef = React.useRef<TransactionColumnId | null>(null);
  React.useEffect(() => {
    if (!refocusRef.current) return;
    rowRef.current
      ?.querySelector<HTMLElement>(`[data-column="${refocusRef.current}"] button`)
      ?.focus();
    refocusRef.current = null;
  }, [columns]);

  // A small move or a short press still sorts; on touch, a swipe still scrolls.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } })
  );

  const labels: Record<TransactionColumnId, string> = {
    date: t`Date`,
    memo: t`Memo`,
    account: t`Account`,
    payee: t`Payee`,
    label: t`Label`,
    category: t`Category`,
    inflow: t`Inflow`,
    outflow: t`Outflow`,
    exchangeRate: t`Budget rate`,
    balance: t`Balance`,
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    onMoveColumn?.(active.id as TransactionColumnId, over.id as TransactionColumnId);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!onMoveColumn || !e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    const column = (e.target as HTMLElement).closest<HTMLElement>('[data-column]')?.dataset.column;
    const index = columns.findIndex((id) => id === column);
    const target = columns[index + (e.key === 'ArrowLeft' ? -1 : 1)];
    if (index < 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (!target) return;
    refocusRef.current = columns[index];
    onMoveColumn(columns[index], target);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToHorizontalAxis]}
      // Wide tables scroll sideways under a drag; the header sits at the top
      // edge, so scrolling up and down has to stay off.
      autoScroll={{ threshold: { x: 0.1, y: 0 } }}
      // Its helper elements can't live inside a table.
      accessibility={{ container: document.body }}
      onDragEnd={handleDragEnd}
    >
      <TableHeader className="sticky top-0 z-20 bg-background shadow-[0_1px_0_hsl(var(--border))]">
        <TableRow ref={rowRef} onKeyDown={handleKeyDown}>
          <TableHead
            style={{ width: columnWidths.checkbox }}
            className="sticky left-0 z-30 group bg-background px-0 select-none"
          >
            <div className="flex items-center justify-center">
              <TransactionSelectionCheckbox
                fillCell
                checked={somePageRowsSelected ? 'indeterminate' : allPageRowsSelected}
                onCheckedChange={(checked) => onToggleSelectPage(checked === true)}
                aria-label={t`Select all transactions on this page`}
              />
            </div>
            <ResizeHandle column="checkbox" onResize={onResize} />
          </TableHead>
          <SortableContext items={[...columns]} strategy={horizontalListSortingStrategy}>
            {columns.map((column) => (
              <MovableHead
                key={column}
                column={column}
                label={labels[column]}
                width={columnWidths[column]}
                movable={!!onMoveColumn}
                sort={sort}
                onSortChange={onSortChange}
                onResize={onResize}
              />
            ))}
          </SortableContext>
          <TableHead
            style={{ width: columnWidths.status }}
            aria-sort={ariaSort(sort, 'status')}
            className="relative group text-center"
          >
            <SortButton
              label={t`Status`}
              sortColumn="status"
              sort={sort}
              onSortChange={onSortChange}
              align="center"
            />
          </TableHead>
        </TableRow>
      </TableHeader>
    </DndContext>
  );
});
