/**
 * Desktop Budget Group Row Component
 *
 * Displays a category group header row in the desktop table view.
 */

import { useState } from 'react';
import { ChevronDown, ChevronUp, Layers } from 'lucide-react';
import { TableRow, TableCell } from '@shared/ui/table';
import { cn } from '@shared/lib/utils';
import { useFormatMaskedMilli } from '@features/budget-planning/lib/useFormatMaskedMilli';
import { GroupNameEditPopover } from '@features/budget-planning/ui/GroupNameEditPopover';
import { AddCategoryButton } from '@features/budget-planning/ui/AddCategoryButton';
import { useSortableDragHandle } from './useSortableDragHandle';
import type { DesktopBudgetGroupRowProps } from './types';
import { GroupShareBadge } from '../GroupShareBadge';
import { PlanningAnimatedNumber } from '../PlanningNumberAnimation';
import { TargetPill } from './TargetPill';
import { getAmountInsets } from './utils';

export function DesktopBudgetGroupRow({
  row,
  totals,
  isCollapsed,
  onToggle,
  onAddCategory,
  onUpdateGroup,
  onDeleteGroup,
  globalLocalizer,
  isUpdating,
  isDeleting,
  dragHandleProps,
  showGroupPercent = false,
  compact = false,
  showTarget = false,
}: DesktopBudgetGroupRowProps) {
  const [editingOpen, setEditingOpen] = useState(false);
  const [editingName, setEditingName] = useState(row.name);
  const formatAmount = useFormatMaskedMilli(globalLocalizer);

  const groupId = row.categoryGroupId ?? null;

  const handleSave = async () => {
    if (groupId !== null) {
      await onUpdateGroup(groupId, editingName);
      setEditingOpen(false);
    }
  };

  const amountInsets = getAmountInsets(showTarget);
  const totalsAssigned = totals?.assigned ?? 0;
  const totalsActivity = totals?.activity ?? 0;
  const totalsAvailable = totals?.available ?? 0;

  const rowProps = dragHandleProps ?? {
    setNodeRef: undefined,
    style: undefined,
    listeners: {},
    attributes: {},
    isDragging: false,
    isOver: false,
  };

  const { setNodeRef, style, listeners, attributes, isDragging, isOver } = rowProps;

  return (
    <TableRow
      ref={setNodeRef as React.Ref<HTMLTableRowElement>}
      style={style}
      className={cn(
        'bg-muted/40 text-sm',
        compact && '[&>td]:py-1',
        isDragging && 'opacity-60',
        isOver && 'ring-2 ring-primary/50'
      )}
    >
      <TableCell className="align-top w-[48px]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="flex h-6 w-6 items-center justify-center rounded bg-muted text-muted-foreground hover:text-foreground"
            onClick={onToggle}
          >
            {isCollapsed ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <GroupNameEditPopover
            groupId={groupId}
            open={editingOpen}
            onOpenChange={(open) => {
              setEditingOpen(open);
              if (open) {
                setEditingName(row.name);
              }
            }}
            name={editingName}
            onNameChange={setEditingName}
            onSave={handleSave}
            onDelete={() => onDeleteGroup(row)}
            isUpdating={isUpdating}
            isDeleting={isDeleting}
            align="start"
          >
            <button
              type="button"
              className="flex items-center gap-2 font-semibold uppercase tracking-wide"
            >
              <span
                className={cn(
                  'inline-flex',
                  dragHandleProps && 'cursor-grab active:cursor-grabbing'
                )}
                {...(dragHandleProps ? listeners : {})}
                {...(dragHandleProps ? attributes : {})}
              >
                <Layers className="h-3.5 w-3.5" />
              </span>
              <span className="truncate">{row.name}</span>
              {showGroupPercent ? <GroupShareBadge share={row.assignedShare} /> : null}
            </button>
          </GroupNameEditPopover>
          {groupId !== null && (
            <AddCategoryButton
              groupId={groupId}
              onAddCategory={onAddCategory}
              className={cn(compact ? 'h-6 w-6' : 'h-7 w-7', 'text-primary hover:bg-primary/10')}
              highlightClassName="border border-primary ring-2 ring-primary/60 bg-primary/10"
            />
          )}
        </div>
      </TableCell>
      <TableCell
        className={cn('text-right font-mono text-sm font-semibold', amountInsets.assigned)}
      >
        <PlanningAnimatedNumber
          value={totalsAssigned}
          formatter={formatAmount}
          className="tabular-nums"
        />
      </TableCell>
      <TableCell
        className={cn(
          'hidden text-right font-mono text-sm font-semibold @[700px]/budget-table:table-cell',
          amountInsets.activity,
          totalsActivity < 0
            ? 'text-red-600'
            : totalsActivity > 0
              ? 'text-green-600'
              : 'text-muted-foreground'
        )}
      >
        <PlanningAnimatedNumber
          value={Math.abs(totalsActivity)}
          formatter={formatAmount}
          className="tabular-nums"
        />
      </TableCell>
      <TableCell
        className={cn(
          'text-right font-mono text-sm font-semibold',
          amountInsets.available,
          totalsAvailable < 0 ? 'text-red-600' : 'text-foreground'
        )}
      >
        <PlanningAnimatedNumber
          value={totalsAvailable}
          formatter={formatAmount}
          className="tabular-nums"
        />
      </TableCell>
      {showTarget && (
        <TableCell className="text-right pr-6">
          <TargetPill
            target={totals?.target ?? null}
            percent={totals?.target ? ((totals.targetFunded ?? 0) / totals.target) * 100 : 0}
            formatter={formatAmount}
            bold
          />
        </TableCell>
      )}
    </TableRow>
  );
}

interface SortableDesktopBudgetGroupRowProps extends Omit<
  DesktopBudgetGroupRowProps,
  'dragHandleProps'
> {
  overId: string | null;
}

export function SortableDesktopBudgetGroupRow({
  row,
  overId,
  ...rest
}: SortableDesktopBudgetGroupRowProps) {
  const dragHandleProps = useSortableDragHandle(row.id, overId);

  return <DesktopBudgetGroupRow row={row} dragHandleProps={dragHandleProps} {...rest} />;
}
