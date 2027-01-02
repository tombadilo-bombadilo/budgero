import { Trans, useLingui } from '@lingui/react/macro';
import { FundingPriorityBadge } from '@features/category-management/ui/FundingPriorityBadge';
import { GoalPausedLabel } from '@features/goal-management/ui/GoalPausedLabel';
import { FundingPriorityEditor } from '@features/category-management/ui/FundingPriorityEditor';
import { useActivityVisibilityOptions } from '@features/budget-planning/lib/useActivityVisibilityOptions';
import { Edit3, Trash, ChevronDown, ChevronRight, EyeOff } from 'lucide-react';
import type { PointerEvent, MouseEvent } from 'react';
import { cn } from '@shared/lib/utils';
import { Button } from '@shared/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@shared/ui/dropdown-menu';
import type { BudgetRow } from '@features/budget-planning/lib/budget-transforms';
import type { MilliUnits } from '@shared/lib/currency/milli';
import { AvailableCell } from './AvailableCell';
import { AllocatedCell } from './AllocatedCell';
import { ActivityButton } from './ActivityButton';
import { CategoryGoalSection } from './CategoryGoalSection';
import { GoalProgressBar } from './GoalProgressBar';
import {
  MOBILE_TABLE_ALLOCATED_CELL,
  MOBILE_TABLE_AVAILABLE_CELL,
  MOBILE_TABLE_GRID,
} from '../mobile-table-columns';

export interface CategoryRowTableLayoutProps {
  item: BudgetRow;
  goalProgress: number;
  isExpanded: boolean;
  isHighlighted: boolean;
  isSelected: boolean;
  globalLocalizer: Intl.NumberFormat;
  currentMonth: string;
  selectedBudgetId: number;
  highlightAllocated: boolean;
  highlightGoalSection: boolean;
  onEditCategory: (item: BudgetRow) => void;
  onDeleteCategory: (item: BudgetRow) => void;
  onHideCategory?: (item: BudgetRow) => void;
  onUpdateAssignment: (categoryId: number, value: number) => Promise<void>;
  onActivityClick: (categoryId: number, categoryName: string) => void;
  onMoveMoney?: (sourceCategoryId: number, amount: number, target: number | 'rta') => Promise<void>;
  setIsEditingAllocated: (editing: boolean) => void;
  moveOpen: boolean;
  setMoveOpen: (open: boolean) => void;
  moveAmount: MilliUnits;
  setMoveAmount: (amount: MilliUnits) => void;
  moveTarget: number | null;
  setMoveTarget: (target: number | null) => void;
  initMovePopover: () => void;
  confirmMove: () => Promise<void>;
  handlePointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  handlePointerUp: () => void;
  handlePointerLeave: () => void;
  handlePointerCancel: () => void;
  handleClick: (event: MouseEvent<HTMLDivElement>) => void;
}

export function CategoryRowTableLayout({
  item,
  goalProgress,
  isExpanded,
  isHighlighted,
  isSelected,
  globalLocalizer,
  currentMonth,
  selectedBudgetId,
  highlightAllocated,
  highlightGoalSection,
  onEditCategory,
  onDeleteCategory,
  onHideCategory,
  onUpdateAssignment,
  onActivityClick,
  onMoveMoney,
  setIsEditingAllocated,
  moveOpen,
  setMoveOpen,
  moveAmount,
  setMoveAmount,
  moveTarget,
  setMoveTarget,
  initMovePopover,
  confirmMove,
  handlePointerDown,
  handlePointerUp,
  handlePointerLeave,
  handlePointerCancel,
  handleClick,
}: CategoryRowTableLayoutProps) {
  const { t } = useLingui();
  const {
    includeScheduledTransactions,
    setIncludeScheduledTransactions,
    includeRecurrentTransactions,
    setIncludeRecurrentTransactions,
  } = useActivityVisibilityOptions();
  return (
    // Presentation wrapper: pointer/click handlers implement long-press +
    // select-handle delegation; the interactive controls live inside the row.
    <div
      role="presentation"
      data-category-id={item.categoryId}
      className={cn(
        'border-b border-border/30 bg-card motion-safe:transition-colors select-none',
        isHighlighted && 'bg-primary/5',
        isSelected && 'bg-primary/10'
      )}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onPointerCancel={handlePointerCancel}
      onClick={handleClick}
    >
      {/* Table row */}
      <div className={cn(MOBILE_TABLE_GRID, 'min-h-12 pl-1 pr-2')}>
        {/* Category name column */}
        <button
          type="button"
          className="flex min-h-12 text-left items-center gap-1 min-w-0 cursor-pointer"
          data-select-handle
          aria-expanded={isExpanded}
        >
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform',
              isExpanded && 'rotate-90'
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1">
              <span className="truncate text-[0.8125rem] font-medium" title={item.name}>
                {item.name}
              </span>
              <FundingPriorityBadge budgetId={selectedBudgetId} priority={item.fundingPriority} />
            </span>
            {item.goalPaused && (
              <span className="flex">
                <GoalPausedLabel />
              </span>
            )}
            {item.goal && <GoalProgressBar row={item} percent={goalProgress} />}
          </span>
        </button>

        {/* Allocated column */}
        <div
          className={cn('text-right whitespace-nowrap', MOBILE_TABLE_ALLOCATED_CELL)}
          data-budget-prevent-row-select="true"
        >
          <AllocatedCell
            item={item}
            globalLocalizer={globalLocalizer}
            onUpdateAssignment={onUpdateAssignment}
            onEditingChange={setIsEditingAllocated}
            inputAlign="right"
            placeholder="0"
            displayClassName={cn(
              'text-xs font-medium text-foreground tabular-nums',
              highlightAllocated && 'ring-1 ring-primary/60 bg-primary/10'
            )}
            inputClassName={cn(
              'h-9 text-xs text-right w-full',
              highlightAllocated && 'ring-1 ring-primary/60'
            )}
          />
        </div>

        {/* Available column */}
        <div className={MOBILE_TABLE_AVAILABLE_CELL}>
          <AvailableCell
            item={item}
            globalLocalizer={globalLocalizer}
            selectedBudgetId={selectedBudgetId}
            currentMonth={currentMonth}
            onMoveMoney={onMoveMoney}
            moveOpen={moveOpen}
            setMoveOpen={setMoveOpen}
            moveAmount={moveAmount}
            setMoveAmount={setMoveAmount}
            moveTarget={moveTarget}
            setMoveTarget={setMoveTarget}
            initMovePopover={initMovePopover}
            onConfirmMove={confirmMove}
            className="flex items-center justify-end gap-0.5 whitespace-nowrap"
            triggerClassName="text-xs font-medium tabular-nums"
            fallbackClassName={cn(
              'text-xs font-medium tabular-nums',
              item.available < 0 ? 'text-red-600 dark:text-red-400' : 'text-foreground'
            )}
          />
        </div>
      </div>

      {/* Expanded section - Activity, Funding priority, Goal, and Actions */}
      {isExpanded && (
        <div
          className={cn(
            'divide-y divide-border/60 border-t border-border/60 bg-muted/35 px-3 text-xs motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 duration-200',
            highlightGoalSection && 'ring-1 ring-primary/60 bg-primary/10'
          )}
        >
          {/* Activity */}
          <div className="flex items-center justify-between gap-2 py-2.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t`Activity display options`}
                  className="inline-flex items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Trans>Activity</Trans>
                  <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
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
            <ActivityButton
              item={item}
              globalLocalizer={globalLocalizer}
              onActivityClick={onActivityClick}
              withTestId
              className={cn(
                'flex items-center gap-1 font-medium tabular-nums transition-colors hover:text-primary',
                (item.displayActivity ?? item.activity) < 0
                  ? 'text-red-600 dark:text-red-400'
                  : (item.displayActivity ?? item.activity) > 0
                    ? 'text-green-600 dark:text-green-400'
                    : 'text-foreground'
              )}
              iconClassName="h-2.5 w-2.5"
            />
          </div>

          {/* Funding priority */}
          <div className="py-2.5">
            <FundingPriorityEditor
              budgetId={selectedBudgetId}
              categoryIds={[item.categoryId]}
              priority={item.fundingPriority ?? 3}
              compact
            />
          </div>

          {/* Goal section (differentiated card) */}
          <div className="py-2.5">
            <CategoryGoalSection
              item={item}
              globalLocalizer={globalLocalizer}
              selectedBudgetId={selectedBudgetId}
              currentMonth={currentMonth}
            />
          </div>

          {/* Actions row (last) */}
          <div className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">
                <Trans>Actions</Trans>
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2 text-xs"
                  onClick={() => onEditCategory(item)}
                >
                  <Trans>
                    <Edit3 className="h-3 w-3 mr-1" />
                    Edit
                  </Trans>
                </Button>
                {onHideCategory && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 text-xs"
                    onClick={(e) => {
                      e.stopPropagation();
                      onHideCategory(item);
                    }}
                  >
                    <Trans>
                      <EyeOff className="h-3 w-3 mr-1" />
                      Hide
                    </Trans>
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2 text-xs text-destructive hover:text-destructive"
                  disabled={Boolean(item.deleteBlockedReason)}
                  aria-describedby={
                    item.deleteBlockedReason ? `delete-blocked-${item.categoryId}` : undefined
                  }
                  onClick={() => onDeleteCategory(item)}
                >
                  <Trans>
                    <Trash className="h-3 w-3 mr-1" />
                    Delete
                  </Trans>
                </Button>
              </div>
            </div>
            {item.deleteBlockedReason && (
              <p
                id={`delete-blocked-${item.categoryId}`}
                className="pt-1 text-[0.6875rem] leading-snug text-muted-foreground"
              >
                {item.deleteBlockedReason}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
