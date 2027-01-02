import { Trans, useLingui } from '@lingui/react/macro';
/**
 * Desktop Budget Table View Component
 *
 * Complete table view for desktop with drag-and-drop support.
 */

import { useMemo, type MouseEvent } from 'react';
import { DndContext, closestCenter } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { ChevronDown } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@shared/ui/dropdown-menu';
import { Table, TableBody, TableHead, TableHeader, TableRow } from '@shared/ui/table';
import { asMilli } from '@shared/lib/currency/milli';
import { cn } from '@shared/lib/utils';
import { useCompactBudgetRows } from '@shared/hooks/useUserPreferences';
import { useUiStore } from '@shared/store/useUiStore';
import { restrictToVerticalAxis } from '@shared/lib/dnd-modifiers';
import type { BudgetRow } from '../../lib/budget-transforms';
import {
  useActivityDeltas,
  useActivityVisibilityOptions,
} from '../../lib/useActivityVisibilityOptions';
import { DesktopBudgetGroupRow, SortableDesktopBudgetGroupRow } from './DesktopBudgetGroupRow';
import {
  DesktopBudgetCategoryRow,
  SortableDesktopBudgetCategoryRow,
} from './DesktopBudgetCategoryRow';
import type { BudgetGroupTotals, DesktopBudgetTableViewProps } from './types';
import { getAmountInsets } from './utils';

export function DesktopBudgetTableView({
  data,
  showGroupPercent = false,
  collapsedGroups,
  groupTotals,
  onToggleGroup,
  onAddCategory,
  onUpdateGroup,
  onDeleteGroup,
  onEditCategory,
  onDeleteCategory,
  onHideCategory,
  onUpdateAssignment,
  onActivityClick,
  onMoveMoney,
  globalLocalizer,
  currentMonth,
  selectedBudgetId,
  selectedCategoryIds,
  onCategoryPress,
  disableSelection = false,
  disableDrag = false,
  sensors,
  onDragStart,
  onDragOver,
  onDragEnd,
  overId,
  isUpdatingGroup = false,
  isDeletingGroup = false,
  activityManaged = false,
}: DesktopBudgetTableViewProps) {
  const { t } = useLingui();
  const { data: compact = true } = useCompactBudgetRows();
  const showTarget = useUiStore((state) => state.showBudgetTargetColumn);
  const showGoalBar = useUiStore((state) => state.showBudgetGoalBars);

  const {
    includeScheduledTransactions,
    setIncludeScheduledTransactions,
    includeRecurrentTransactions,
    setIncludeRecurrentTransactions,
  } = useActivityVisibilityOptions();

  const rawDeltas = useActivityDeltas(
    selectedBudgetId,
    currentMonth,
    includeScheduledTransactions,
    includeRecurrentTransactions
  );
  const activityDeltaByCategory = useMemo(
    () => (activityManaged ? new Map<number, number>() : rawDeltas),
    [activityManaged, rawDeltas]
  );

  const adjustedData = useMemo(() => {
    if (activityDeltaByCategory.size === 0) return data;
    return data.map((row) => {
      if (row.isGroup) return row;
      const delta = activityDeltaByCategory.get(row.categoryId);
      if (!delta) return row;
      return {
        ...row,
        displayActivity: asMilli(row.activity + delta),
        displayAvailable: asMilli(row.available + delta),
      };
    });
  }, [data, activityDeltaByCategory]);

  const adjustedGroupTotals = useMemo(() => {
    if (activityDeltaByCategory.size === 0) return groupTotals;
    const next = new Map<string, BudgetGroupTotals>();
    for (const [groupId, totals] of groupTotals) {
      next.set(groupId, { ...totals });
    }
    for (const row of data) {
      if (row.isGroup || !row.parentId) continue;
      const delta = activityDeltaByCategory.get(row.categoryId);
      if (!delta) continue;
      const current = next.get(row.parentId);
      if (current) {
        current.activity += delta;
        current.available += delta;
      }
    }
    return next;
  }, [data, groupTotals, activityDeltaByCategory]);

  const filteredData = useMemo(
    () =>
      adjustedData.filter((row) => {
        if (row.isGroup) return true;
        if (!row.parentId) return true;
        return !collapsedGroups.has(row.parentId);
      }),
    [adjustedData, collapsedGroups]
  );

  const amountInsets = getAmountInsets(showTarget);
  const headClass = 'h-8 text-xs font-medium uppercase tracking-wide text-muted-foreground';
  // Sticks right below the sticky toolbar (offset set by BudgetTable).
  const tableHeader = (
    <TableHeader
      data-budget-sticky-header
      className="sticky top-[var(--budget-toolbar-offset,0px)] z-20 bg-background shadow-[0_1px_0_var(--border)]"
    >
      <TableRow>
        <TableHead className={cn(headClass, 'w-[48px]')} />
        <TableHead className={cn(headClass, 'w-auto')}>
          <Trans>Category</Trans>
        </TableHead>
        <TableHead className={cn(headClass, 'w-[140px] text-right', amountInsets.assigned)}>
          <Trans>Assigned</Trans>
        </TableHead>
        <TableHead
          className={cn(
            headClass,
            'hidden w-[140px] text-right @[700px]/budget-table:table-cell',
            amountInsets.activity
          )}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t`Activity display options`}
                className="inline-flex items-center justify-end gap-1 rounded-sm uppercase tracking-wide hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Trans>Activity</Trans>
                <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuCheckboxItem
                checked={includeScheduledTransactions}
                onCheckedChange={(checked) => setIncludeScheduledTransactions(checked === true)}
                onSelect={(e) => e.preventDefault()}
              >
                <Trans>Include Scheduled transactions</Trans>
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={includeRecurrentTransactions}
                onCheckedChange={(checked) => setIncludeRecurrentTransactions(checked === true)}
                onSelect={(e) => e.preventDefault()}
              >
                <Trans>Include Recurrent transactions</Trans>
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableHead>
        <TableHead className={cn(headClass, 'w-[160px] text-right', amountInsets.available)}>
          <Trans>Available</Trans>
        </TableHead>
        {showTarget && (
          <TableHead className={cn(headClass, 'w-px whitespace-nowrap text-right pr-6')}>
            <Trans>Target</Trans>
          </TableHead>
        )}
      </TableRow>
    </TableHeader>
  );

  const handleCategorySelect =
    disableSelection || !onCategoryPress
      ? undefined
      : (event: MouseEvent<HTMLElement>, item: BudgetRow) => {
          onCategoryPress(event as MouseEvent<HTMLDivElement>, item);
        };

  // One row-rendering tree for both the static and the sortable table. The
  // sortable wrappers call useSortable, which requires a surrounding
  // DndContext — that is why the fork exists at the component level.
  const renderTable = (sortable: boolean) => (
    // No scroll container between the header and the page's scroll area, or
    // the sticky header would stick to that instead: clip (not hidden/auto)
    // keeps the rounded corners without creating one.
    <div
      className="overflow-clip rounded-lg border border-border/60 bg-background"
      data-row-density={compact ? 'compact' : 'comfortable'}
    >
      <Table className="w-full" containerClassName="@container/budget-table overflow-x-visible">
        {tableHeader}
        <TableBody>
          {filteredData.map((item) => {
            if (item.isGroup) {
              const groupProps = {
                row: item,
                totals: adjustedGroupTotals.get(item.id),
                showGroupPercent,
                isCollapsed: collapsedGroups.has(item.id),
                onToggle: () => onToggleGroup(item.id),
                onAddCategory,
                onUpdateGroup,
                onDeleteGroup,
                globalLocalizer,
                isUpdating: isUpdatingGroup,
                isDeleting: isDeletingGroup,
                compact,
                showTarget,
              };
              return sortable ? (
                <SortableDesktopBudgetGroupRow key={item.id} {...groupProps} overId={overId} />
              ) : (
                <DesktopBudgetGroupRow key={item.id} {...groupProps} />
              );
            }
            const categoryProps = {
              row: item,
              globalLocalizer,
              currentMonth,
              selectedBudgetId,
              onEditCategory,
              onDeleteCategory,
              onHideCategory,
              onUpdateAssignment,
              onActivityClick,
              onMoveMoney,
              onSelect: handleCategorySelect,
              isSelected: Boolean(selectedCategoryIds?.has(item.categoryId)),
              selectable: !disableSelection,
              compact,
              showTarget,
              showGoalBar,
            };
            return sortable ? (
              <SortableDesktopBudgetCategoryRow key={item.id} {...categoryProps} overId={overId} />
            ) : (
              <DesktopBudgetCategoryRow key={item.id} {...categoryProps} />
            );
          })}
        </TableBody>
      </Table>
    </div>
  );

  if (disableDrag) {
    return renderTable(false);
  }

  const sortableItems = filteredData.map((item) => item.id);
  return (
    <DndContext
      sensors={sensors}
      modifiers={[restrictToVerticalAxis]}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
    >
      <SortableContext items={sortableItems} strategy={verticalListSortingStrategy}>
        {renderTable(true)}
      </SortableContext>
    </DndContext>
  );
}
