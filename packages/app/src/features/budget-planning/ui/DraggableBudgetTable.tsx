import { Trans, useLingui } from '@lingui/react/macro';
/**
 * Draggable Budget Table
 *
 * Main budget table with drag-and-drop reordering support.
 * Supports multiple layout variants (mobile cards, compact, table, desktop-table).
 */

import { useState, useMemo, useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { asMilli } from '@shared/lib/currency/milli';
import {
  DndContext,
  DragEndEvent,
  DragOverEvent,
  DragStartEvent,
  TraversalOrder,
  closestCenter,
  KeyboardSensor,
  TouchSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { restrictToVerticalAxis } from '@shared/lib/dnd-modifiers';
import { cn } from '@shared/lib/utils';
import { useShowGroupPercent } from '@shared/hooks/useUserPreferences';
import {
  useActivityDeltas,
  useActivityVisibilityOptions,
} from '../lib/useActivityVisibilityOptions';
import { useFormatMaskedMilli } from '../lib/useFormatMaskedMilli';
import { BudgetRow } from '../lib/budget-transforms';
import { DraggableCategoryGroupRow } from './DraggableCategoryGroupRow';
import { DraggableCategoryRow } from './DraggableCategoryRow';
import { CategoryGroupRow } from './CategoryGroupRow';
import { CategoryRow } from './category-row';
import { EmptyStateDisplay } from './EmptyStateDisplay';
import {
  MOBILE_TABLE_ALLOCATED_CELL,
  MOBILE_TABLE_AVAILABLE_CELL,
  MOBILE_TABLE_GRID,
  OPAQUE_CARD_SURFACE,
  mobileTableColumnVars,
} from './mobile-table-columns';
import {
  DesktopBudgetTableView,
  getMonthlyTarget,
  getTargetFundedPercent,
  type BudgetGroupTotals,
} from './desktop-table';

interface DraggableBudgetTableProps {
  data: BudgetRow[];
  unfilteredData?: BudgetRow[];
  /** Rows the group totals add up (the open budget view; default: all rows). */
  totalsData?: BudgetRow[];
  searchTerm: string;
  collapsedGroups: Set<string>;
  expandedCategories: Set<string>;
  highlightedCategoryId: number | null;
  onToggleGroup: (groupId: string) => void;
  onToggleCategory?: (categoryId: string) => void;
  onAddCategory: (groupId: number) => void;
  onUpdateGroup: (id: number, name: string) => Promise<void>;
  onDeleteGroup: (item: BudgetRow) => Promise<void>;
  onEditCategory: (item: BudgetRow) => void;
  onDeleteCategory: (item: BudgetRow) => void;
  onHideCategory?: (item: BudgetRow) => void;
  onUpdateAssignment: (categoryId: number, value: number) => Promise<void>;
  onActivityClick: (categoryId: number, categoryName: string) => void;
  onMoveMoney?: (sourceCategoryId: number, amount: number, target: number | 'rta') => Promise<void>;
  onReorderItems: (
    items: BudgetRow[],
    movedCategoryInfo?: {
      categoryId: number;
      oldGroupId: number;
      newGroupId: number;
    }
  ) => void;
  globalLocalizer: Intl.NumberFormat;
  currentMonth: string;
  selectedBudgetId: number;
  isUpdatingGroup?: boolean;
  isDeletingGroup?: boolean;
  disableDrag?: boolean;
  selectedCategoryIds?: Set<number>;
  onCategoryPress?: (event: MouseEvent<HTMLDivElement>, item: BudgetRow) => void;
  onCategoryLongPress?: (event: PointerEvent<HTMLDivElement>, item: BudgetRow) => void;
  longPressDuration?: number;
  layoutVariant?: 'desktop-table' | 'mobile-table';
  disableSelection?: boolean;
}

export function DraggableBudgetTable({
  data,
  unfilteredData,
  totalsData,
  searchTerm,
  collapsedGroups,
  expandedCategories,
  highlightedCategoryId,
  onToggleGroup,
  onToggleCategory,
  onAddCategory,
  onUpdateGroup,
  onDeleteGroup,
  onEditCategory,
  onDeleteCategory,
  onHideCategory,
  onUpdateAssignment,
  onActivityClick,
  onMoveMoney,
  onReorderItems,
  globalLocalizer,
  currentMonth,
  selectedBudgetId,
  isUpdatingGroup = false,
  isDeletingGroup = false,
  disableDrag = false,
  selectedCategoryIds,
  onCategoryPress,
  onCategoryLongPress,
  longPressDuration,
  layoutVariant = 'mobile-table',
  disableSelection = false,
}: DraggableBudgetTableProps) {
  const { t } = useLingui();
  const { data: showGroupPercent = false } = useShowGroupPercent();
  const formatAmount = useFormatMaskedMilli(globalLocalizer);
  const { includeScheduledTransactions, includeRecurrentTransactions } =
    useActivityVisibilityOptions();
  const activityDeltaByCategory = useActivityDeltas(
    selectedBudgetId,
    currentMonth,
    includeScheduledTransactions,
    includeRecurrentTransactions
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
  const adjustedTotalsData = useMemo(() => {
    const source = totalsData || unfilteredData || data;
    if (activityDeltaByCategory.size === 0) return source;
    return source.map((row) => {
      if (row.isGroup) return row;
      const delta = activityDeltaByCategory.get(row.categoryId);
      if (!delta) return row;
      return {
        ...row,
        displayActivity: asMilli(row.activity + delta),
        displayAvailable: asMilli(row.available + delta),
      };
    });
  }, [totalsData, unfilteredData, data, activityDeltaByCategory]);
  const isTableLayout = layoutVariant === 'mobile-table';
  const [activeId, setActiveId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const tableRootRef = useRef<HTMLDivElement | null>(null);
  const dragPointerYRef = useRef<number | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // Sticky-header-aware auto-scroll while dragging in mobile-table mode:
  // dnd-kit's built-in scroller measures from the scroll container's top edge,
  // which sits behind the sticky toolbar and column header. Scroll the inner
  // table container smoothly whenever the dragged pointer nears the visible
  // top (below the sticky headers) or bottom edge.
  useEffect(() => {
    if (!activeId || !isTableLayout) return;
    const root = tableRootRef.current;
    const scrollEl =
      root?.closest<HTMLElement>('[data-budget-scroll-container]') ??
      root?.closest<HTMLElement>('.overflow-y-auto');
    if (!scrollEl) return;

    let rafId = 0;

    const onPointerMove = (event: globalThis.PointerEvent) => {
      dragPointerYRef.current = event.clientY;
    };
    const onTouchMove = (event: globalThis.TouchEvent) => {
      const touch = event.touches[0];
      if (touch) dragPointerYRef.current = touch.clientY;
    };

    const step = () => {
      const pointerY = dragPointerYRef.current;
      if (pointerY !== null) {
        const scrollRect = scrollEl.getBoundingClientRect();
        const stickyHeaders = scrollEl.querySelectorAll<HTMLElement>('[data-budget-sticky-header]');
        let topBound = scrollRect.top;
        stickyHeaders.forEach((header) => {
          const rect = header.getBoundingClientRect();
          if (rect.height > 0 && rect.bottom > topBound) {
            topBound = rect.bottom;
          }
        });
        const bottomBound = Math.min(scrollRect.bottom, window.innerHeight - 72);
        const edgeZone = 72;
        const maxSpeed = 14;

        if (pointerY < topBound + edgeZone && scrollEl.scrollTop > 0) {
          const ratio = Math.min(1, (topBound + edgeZone - pointerY) / edgeZone);
          scrollEl.scrollTop -= Math.max(2, Math.round(ratio * maxSpeed));
        } else if (
          pointerY > bottomBound - edgeZone &&
          scrollEl.scrollTop + scrollEl.clientHeight < scrollEl.scrollHeight
        ) {
          const ratio = Math.min(1, (pointerY - (bottomBound - edgeZone)) / edgeZone);
          scrollEl.scrollTop += Math.max(2, Math.round(ratio * maxSpeed));
        }
      }
      rafId = window.requestAnimationFrame(step);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    rafId = window.requestAnimationFrame(step);

    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('touchmove', onTouchMove);
      window.cancelAnimationFrame(rafId);
      dragPointerYRef.current = null;
    };
  }, [activeId, isTableLayout]);

  const sortableItems = data.map((item) => item.id);

  const handleDragStart = (event: DragStartEvent) => {
    const activator = event.activatorEvent;
    if (activator && 'clientY' in activator && typeof activator.clientY === 'number') {
      dragPointerYRef.current = activator.clientY;
    } else if (
      activator &&
      'touches' in activator &&
      (activator as globalThis.TouchEvent).touches?.[0]
    ) {
      dragPointerYRef.current = (activator as globalThis.TouchEvent).touches[0].clientY;
    }
    setActiveId(event.active.id as string);
  };

  const handleDragCancel = () => {
    dragPointerYRef.current = null;
    setActiveId(null);
    setOverId(null);
  };

  const handleDragOver = (event: DragOverEvent) => {
    setOverId(event.over?.id as string | null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;

    if (!over || active.id === over.id) {
      setActiveId(null);
      setOverId(null);
      return;
    }

    const activeItem = data.find((item) => item.id === active.id);
    const overItem = data.find((item) => item.id === over.id);

    if (!activeItem || !overItem) {
      setActiveId(null);
      setOverId(null);
      return;
    }

    const newData = [...data];
    const activeIndex = newData.findIndex((item) => item.id === active.id);
    const overIndex = newData.findIndex((item) => item.id === over.id);

    let movedCategoryInfo:
      { categoryId: number; oldGroupId: number; newGroupId: number } | undefined;

    if (!activeItem.isGroup) {
      if (overItem.isGroup) {
        const updatedCategory = { ...activeItem, parentId: overItem.id };

        if (
          activeItem.parentId !== overItem.id &&
          activeItem.categoryId &&
          overItem.categoryGroupId
        ) {
          const oldGroup = data.find((item) => item.id === activeItem.parentId);
          if (oldGroup?.categoryGroupId) {
            movedCategoryInfo = {
              categoryId: activeItem.categoryId,
              oldGroupId: oldGroup.categoryGroupId,
              newGroupId: overItem.categoryGroupId,
            };
          }
        }

        newData.splice(activeIndex, 1);
        const insertIndex = newData.findIndex((item) => item.id === overItem.id) + 1;
        newData.splice(insertIndex, 0, updatedCategory);
      } else {
        const targetGroupId = overItem.parentId;
        const isSameGroup = activeItem.parentId === targetGroupId;
        const movingDown = activeIndex < overIndex;

        let updatedCategory = activeItem;
        if (!isSameGroup) {
          updatedCategory = { ...activeItem, parentId: targetGroupId };

          if (activeItem.categoryId && targetGroupId) {
            const oldGroup = data.find((item) => item.id === activeItem.parentId);
            const newGroup = data.find((item) => item.id === targetGroupId);

            if (oldGroup?.categoryGroupId && newGroup?.categoryGroupId) {
              movedCategoryInfo = {
                categoryId: activeItem.categoryId,
                oldGroupId: oldGroup.categoryGroupId,
                newGroupId: newGroup.categoryGroupId,
              };
            }
          }
        }

        newData.splice(activeIndex, 1);
        let insertIndex = newData.findIndex((item) => item.id === overItem.id);

        if (movingDown && isSameGroup) {
          insertIndex++;
        }

        if (!isSameGroup && movingDown) {
          insertIndex++;
        }

        newData.splice(insertIndex, 0, updatedCategory);
      }
    } else if (overItem.isGroup) {
      const draggedGroup = newData[activeIndex];
      const movingDown = activeIndex < overIndex;

      const draggedGroupItems = [];
      for (let i = activeIndex + 1; i < newData.length; i++) {
        if (newData[i].isGroup) break;
        if (newData[i].parentId === draggedGroup.id) {
          draggedGroupItems.push(newData[i]);
        }
      }

      const removedItems = newData.splice(activeIndex, 1 + draggedGroupItems.length);

      let insertIndex;
      if (movingDown) {
        insertIndex = newData.findIndex((item) => item.id === overItem.id);
        for (let i = insertIndex + 1; i < newData.length; i++) {
          if (newData[i].isGroup) break;
          if (newData[i].parentId === overItem.id) {
            insertIndex = i;
          }
        }
        insertIndex++;
      } else {
        insertIndex = newData.findIndex((item) => item.id === overItem.id);
      }

      newData.splice(insertIndex, 0, ...removedItems);
    }

    onReorderItems(newData, movedCategoryInfo);
    dragPointerYRef.current = null;
    setActiveId(null);
    setOverId(null);
  };

  const groupTotals = useMemo(() => {
    const totals = new Map<string, BudgetGroupTotals>();
    const dataForTotals = adjustedTotalsData;
    dataForTotals.forEach((row) => {
      if (!row.isGroup && row.parentId) {
        const current = totals.get(row.parentId) || { assigned: 0, activity: 0, available: 0 };
        current.assigned += row.assigned;
        current.activity += row.displayActivity ?? row.activity;
        current.available += row.displayAvailable ?? row.available;
        const target = getMonthlyTarget(row);
        if (target !== null) {
          current.target = (current.target ?? 0) + target;
          current.targetFunded =
            (current.targetFunded ?? 0) + (target * getTargetFundedPercent(row)) / 100;
        }
        totals.set(row.parentId, current);
      }
    });
    return totals;
  }, [adjustedTotalsData]);

  // Same width for a column in every row and the header (mobile table only).
  const columnRows = unfilteredData || data;
  const columnVars = useMemo(
    () =>
      isTableLayout
        ? mobileTableColumnVars({
            allocatedLabel: t`Assigned`,
            availableLabel: t`Available`,
            allocatedValues: columnRows.map((row) => formatAmount(row.assigned)),
            availableValues: columnRows.map((row) => formatAmount(row.available)),
          })
        : undefined,
    [isTableLayout, columnRows, formatAmount, t]
  );

  // Headers stick right below the sticky toolbar (offset set by BudgetTable).
  const header = isTableLayout ? (
    // Square opaque cover, so rows don't show through the rounded corners
    // or the tinted header while they scroll under it.
    <div
      className={cn('sticky top-[var(--budget-toolbar-offset,0px)] z-10', OPAQUE_CARD_SURFACE)}
      style={columnVars}
      data-budget-sticky-header
    >
      <div
        className={cn(
          MOBILE_TABLE_GRID,
          'bg-muted/90 border-x border-x-transparent border-b border-border/40 rounded-t-lg',
          'py-2 text-[0.625rem] uppercase tracking-wider font-medium text-muted-foreground pr-2',
          disableDrag ? 'pl-2.5' : 'pl-11'
        )}
      >
        <div>
          <Trans>Category</Trans>
        </div>
        <div className={cn('text-right', MOBILE_TABLE_ALLOCATED_CELL)}>
          <Trans>Assigned</Trans>
        </div>
        <div className={cn('text-right', MOBILE_TABLE_AVAILABLE_CELL)}>
          <span className="pr-3.5">
            <Trans>Available</Trans>
          </span>
        </div>
      </div>
    </div>
  ) : null;

  if (data.length === 0) {
    return (
      <>
        {header}
        <EmptyStateDisplay type="no-search-results" searchTerm={searchTerm} />
      </>
    );
  }

  if (layoutVariant === 'desktop-table') {
    return (
      <DesktopBudgetTableView
        data={adjustedData}
        activityManaged
        collapsedGroups={collapsedGroups}
        groupTotals={groupTotals}
        showGroupPercent={showGroupPercent}
        onToggleGroup={onToggleGroup}
        onAddCategory={onAddCategory}
        onUpdateGroup={onUpdateGroup}
        onDeleteGroup={onDeleteGroup}
        onEditCategory={onEditCategory}
        onDeleteCategory={onDeleteCategory}
        onHideCategory={onHideCategory}
        onUpdateAssignment={onUpdateAssignment}
        onActivityClick={onActivityClick}
        onMoveMoney={onMoveMoney}
        globalLocalizer={globalLocalizer}
        currentMonth={currentMonth}
        selectedBudgetId={selectedBudgetId}
        selectedCategoryIds={selectedCategoryIds}
        onCategoryPress={onCategoryPress}
        disableSelection={disableSelection}
        disableDrag={disableDrag}
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        overId={overId}
        isUpdatingGroup={isUpdatingGroup}
        isDeletingGroup={isDeletingGroup}
      />
    );
  }

  // One row-rendering tree for both the static and the draggable list. The
  // draggable wrappers call useSortable, which requires a surrounding
  // DndContext — that is why the fork exists at the component level.
  const renderRows = (sortable: boolean) =>
    adjustedData.map((item) => {
      if (item.isGroup) {
        const groupProps = {
          item,
          isCollapsed: collapsedGroups.has(item.id),
          onToggle: () => onToggleGroup(item.id),
          onAddCategory,
          onUpdateGroup,
          onDeleteGroup,
          globalLocalizer,
          isUpdating: isUpdatingGroup,
          isDeleting: isDeletingGroup,
          showGroupPercent,
        };
        return sortable ? (
          <DraggableCategoryGroupRow
            key={item.id}
            id={item.id}
            {...groupProps}
            isDragging={activeId === item.id}
            isOver={overId === item.id}
          />
        ) : (
          <CategoryGroupRow key={item.id} {...groupProps} />
        );
      }
      const rowProps = {
        item,
        isExpanded: expandedCategories.has(item.id),
        isHighlighted: highlightedCategoryId === item.categoryId,
        onEditCategory,
        onDeleteCategory,
        onHideCategory,
        onUpdateAssignment,
        onActivityClick,
        onMoveMoney,
        globalLocalizer,
        currentMonth,
        selectedBudgetId,
        isSelected: Boolean(selectedCategoryIds?.has(item.categoryId)),
        onPress: onCategoryPress
          ? (event: MouseEvent<HTMLDivElement>) => onCategoryPress(event, item)
          : undefined,
        onLongPress: onCategoryLongPress
          ? (event: PointerEvent<HTMLDivElement>) => onCategoryLongPress(event, item)
          : undefined,
        longPressDuration,
        onToggleExpand: onToggleCategory ? () => onToggleCategory(item.id) : undefined,
      };
      return sortable ? (
        <DraggableCategoryRow
          key={item.id}
          id={item.id}
          {...rowProps}
          isDragging={activeId === item.id}
          isOver={overId === item.id}
        />
      ) : (
        <CategoryRow key={item.id} {...rowProps} />
      );
    });

  if (disableDrag) {
    return (
      <>
        {header}
        <div
          className={cn(
            !isTableLayout && 'select-none',
            isTableLayout
              ? 'rounded-b-lg border-x border-b border-border/60 bg-card overflow-hidden'
              : 'space-y-0.5'
          )}
          style={columnVars}
          data-budget-table-root
        >
          {renderRows(false)}
        </div>
      </>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      modifiers={[restrictToVerticalAxis]}
      collisionDetection={closestCenter}
      autoScroll={isTableLayout ? false : { order: TraversalOrder.ReversedTreeOrder }}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <SortableContext items={sortableItems} strategy={verticalListSortingStrategy}>
        {header}
        <div
          ref={tableRootRef}
          className={cn(
            isTableLayout
              ? 'rounded-b-lg border-x border-b border-border/60 bg-card overflow-x-clip'
              : 'space-y-0.5'
          )}
          style={columnVars}
          data-budget-table-root
        >
          {renderRows(true)}
        </div>
      </SortableContext>
    </DndContext>
  );
}
