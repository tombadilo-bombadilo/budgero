import { Trans, useLingui } from '@lingui/react/macro';
import {
  Eye,
  EyeOff,
  ChevronUp,
  ChevronDown,
  Target,
  MoreHorizontal,
  Plus,
  ArrowUpDown,
  Check,
} from 'lucide-react';
import { AssignDropdown } from '@features/budget-planning/ui/assign-dropdown';
import { SearchAndFilterControls } from '@features/budget-planning/ui/SearchAndFilterControls';
import type { BudgetTableToolbarControls } from '@features/budget-planning/ui/BudgetTable';
import type { Goal, GetMonthlyBudgetRow } from '@budgero/core/browser';
import { ReadyToAssignHelpPopover } from '@features/budgeting/ui/ReadyToAssignHelpPopover';
import { Button } from '@shared/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@shared/ui/dropdown-menu';
import { cn } from '@shared/lib/utils';
import { useEffect, type ReactNode } from 'react';
import { noteReadyToAssign } from '@shared/lib/analytics/first-month';
import { useFormatMaskedMilli } from '@features/budget-planning/lib/useFormatMaskedMilli';
import { PlanningAnimatedNumber } from '@features/budget-planning/ui/PlanningNumberAnimation';

interface BudgetToolbarProps {
  readyToAssign: number;
  /** readyToAssign is this month's real figure (not loading or a placeholder). */
  readyToAssignSettled?: boolean;
  globalLocalizer: Intl.NumberFormat;
  currentMonth: string;
  budgetId: number;
  budgetRows: GetMonthlyBudgetRow[];
  goals: Goal[];
  controls: BudgetTableToolbarControls;
  className?: string;
  stickyOffset?: string;
  assignDropdownVariant?: 'small' | 'default';
  hideSearch?: boolean;
  hideCollapseButton?: boolean;
  showFilter?: boolean;
  extraContent?: ReactNode;
  hideResetOrder?: boolean;
  compact?: boolean;
  /**
   * Compact chrome for the mobile Tight layout: month + overflow menu, then
   * RTA + Assign on a full-width second row. Takes precedence over `compact` / `stackedHeader`.
   */
  tight?: boolean;
  /**
   * Stack the Ready-to-Assign hero and the period controls as two full-width
   * rows instead of placing them side by side. Used on mobile (non-compact)
   * where the side-by-side layout leaves the period controls floating.
   */
  stackedHeader?: boolean;
  showHiddenCategories?: boolean;
  onToggleHiddenCategories?: () => void;
  hasHiddenCategories?: boolean;
  /** Desktop table only: show/hide the goal Target column. */
  showTargetColumn?: boolean;
  onToggleTargetColumn?: () => void;
  /** Render a compact round + button next to the category filter to add a category group. */
  showAddCategoryGroupButton?: boolean;
  /** Mobile reorder lock toggle: when true, drag handles and reordering are enabled. */
  reorderMode?: boolean;
  onToggleReorderMode?: () => void;
}

export function BudgetToolbar({
  readyToAssign,
  readyToAssignSettled = false,
  globalLocalizer,
  currentMonth,
  budgetId,
  budgetRows,
  goals,
  controls,
  className,
  stickyOffset = '0px',
  assignDropdownVariant = 'small',
  hideSearch = false,
  hideCollapseButton = false,
  showFilter = true,
  extraContent,
  hideResetOrder = false,
  compact = false,
  tight = false,
  stackedHeader = false,
  showHiddenCategories = false,
  onToggleHiddenCategories,
  hasHiddenCategories = false,
  showTargetColumn = false,
  onToggleTargetColumn,
  showAddCategoryGroupButton = false,
  reorderMode = false,
  onToggleReorderMode,
}: BudgetToolbarProps) {
  const { t } = useLingui();

  // readyToAssign is stored milliunits; AnimatedNumber interpolates the raw
  // value, so the formatter converts to decimal each frame.
  const formatAmount = useFormatMaskedMilli(globalLocalizer);

  useEffect(() => {
    noteReadyToAssign(readyToAssign, readyToAssignSettled);
  }, [readyToAssign, readyToAssignSettled]);

  // Tone the Ready-to-Assign pill by state: money to assign (green),
  // over-budgeted (red), or fully assigned (neutral).
  const rtaTone =
    readyToAssign > 0
      ? {
          box: 'border-emerald-500/30 bg-emerald-500/10',
          value: 'text-emerald-600 dark:text-emerald-400',
          divider: 'border-emerald-500/25',
          dot: 'bg-emerald-500',
        }
      : readyToAssign < 0
        ? {
            box: 'border-red-500/30 bg-red-500/10',
            value: 'text-red-600 dark:text-red-400',
            divider: 'border-red-500/25',
            dot: 'bg-red-500',
          }
        : {
            box: 'border-border/70 bg-muted/40',
            value: 'text-foreground',
            divider: 'border-border/70',
            dot: 'bg-muted-foreground/40',
          };

  if (tight) {
    const allExpanded = controls.collapsedGroups.size === 0;
    return (
      <div
        className={cn('sticky z-30', className)}
        style={{ top: stickyOffset }}
        data-budget-toolbar
      >
        {/* Two rows: the month and the menu, then Ready to Assign at full width,
            so the amount is never cut off on a narrow phone. */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1 px-1 pt-1">
          {/* Empty left column keeps the month selector centred. */}
          <div />
          <div className="flex min-w-0 items-center justify-center">{extraContent}</div>
          <div className="flex justify-end">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0"
                  aria-label={t`More budget actions`}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[10rem]">
                {!hideCollapseButton && (
                  <DropdownMenuItem onSelect={() => controls.onToggleAllGroups()}>
                    {allExpanded ? (
                      <>
                        <ChevronUp className="mr-2 h-3.5 w-3.5" />
                        <Trans>Collapse all</Trans>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="mr-2 h-3.5 w-3.5" />
                        <Trans>Expand all</Trans>
                      </>
                    )}
                  </DropdownMenuItem>
                )}
                {hasHiddenCategories && onToggleHiddenCategories && (
                  <DropdownMenuItem onSelect={() => onToggleHiddenCategories()}>
                    {showHiddenCategories ? (
                      <>
                        <EyeOff className="mr-2 h-3.5 w-3.5" />
                        <Trans>Hide hidden</Trans>
                      </>
                    ) : (
                      <>
                        <Eye className="mr-2 h-3.5 w-3.5" />
                        <Trans>Show hidden</Trans>
                      </>
                    )}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <div className="px-1 pb-1 pt-0.5">
          <div
            className={cn(
              'flex min-w-0 items-center justify-center gap-1 rounded-md border px-1.5 py-0.5 text-xs shadow-sm',
              rtaTone.box
            )}
          >
            <span className="shrink-0 text-muted-foreground">
              <Trans>RTA</Trans>
            </span>
            <PlanningAnimatedNumber
              value={readyToAssign}
              formatter={formatAmount}
              className={cn('min-w-0 truncate font-semibold tabular-nums', rtaTone.value)}
              data-testid="ready-to-assign-value"
            />
            <AssignDropdown
              readyToAssign={readyToAssign}
              currentMonth={currentMonth}
              budgetId={budgetId}
              budgetData={budgetRows}
              goals={goals}
              globalLocalizer={globalLocalizer}
              variant="small"
            />
          </div>
        </div>
      </div>
    );
  }

  if (compact) {
    return (
      <div
        className={cn('sticky z-30', className)}
        style={{ top: stickyOffset }}
        data-budget-toolbar
      >
        <div className="bg-background/60 py-1 backdrop-blur-md supports-[backdrop-filter]:bg-background/50">
          <div
            className={cn(
              'flex items-center justify-center gap-1.5 rounded-md border mx-1 px-2 py-0.5 text-xs shadow-sm',
              rtaTone.box
            )}
          >
            <span className="text-muted-foreground shrink-0">
              <Trans>RTA</Trans>
            </span>
            <PlanningAnimatedNumber
              value={readyToAssign}
              formatter={formatAmount}
              className={cn('font-semibold shrink-0 tabular-nums', rtaTone.value)}
              data-testid="ready-to-assign-value"
            />
            <div>
              <AssignDropdown
                readyToAssign={readyToAssign}
                currentMonth={currentMonth}
                budgetId={budgetId}
                budgetData={budgetRows}
                goals={goals}
                globalLocalizer={globalLocalizer}
                variant="small"
                fullWidth
              />
            </div>
          </div>
          {extraContent && <div className="flex justify-center pt-1">{extraContent}</div>}
          {(!hideCollapseButton || (hasHiddenCategories && onToggleHiddenCategories)) && (
            <div className="flex items-center justify-between gap-1 px-2 pt-1">
              {!hideCollapseButton && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={controls.onToggleAllGroups}
                  className="h-6 px-2 text-xs gap-1"
                >
                  {controls.collapsedGroups.size === 0 ? (
                    <Trans>
                      <ChevronUp className="h-3 w-3" />
                      Collapse
                    </Trans>
                  ) : (
                    <Trans>
                      <ChevronDown className="h-3 w-3" />
                      Expand
                    </Trans>
                  )}
                </Button>
              )}
              {hasHiddenCategories && onToggleHiddenCategories && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onToggleHiddenCategories}
                  className="h-6 px-2 text-xs gap-1"
                >
                  {showHiddenCategories ? (
                    <Trans>
                      <EyeOff className="h-3 w-3" />
                      Hide hidden
                    </Trans>
                  ) : (
                    <Trans>
                      <Eye className="h-3 w-3" />
                      Show hidden
                    </Trans>
                  )}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={cn('sticky z-30', className)} style={{ top: stickyOffset }} data-budget-toolbar>
      <div className="bg-background/70 px-3 py-2 backdrop-blur-md supports-[backdrop-filter]:bg-background/55 sm:px-4 lg:px-5">
        <div className="flex flex-col gap-2">
          {/* Top zone — Ready to Assign hero + period controls */}
          <div
            className={cn(
              stackedHeader ? 'flex flex-col gap-2' : 'flex flex-wrap items-center gap-x-3 gap-y-2'
            )}
          >
            <div
              className={cn(
                'flex items-stretch overflow-hidden rounded-lg border shadow-sm transition-colors',
                rtaTone.box,
                stackedHeader && 'w-full'
              )}
            >
              <div
                className={cn(
                  'flex flex-col justify-center py-1 pl-2.5 pr-3',
                  stackedHeader && 'min-w-0 flex-1'
                )}
              >
                <div className="flex items-center gap-1">
                  <span className={cn('h-1.5 w-1.5 rounded-full', rtaTone.dot)} />
                  <span className="text-[0.625rem] font-medium uppercase tracking-[0.08em] leading-none text-muted-foreground">
                    <Trans>Ready to assign</Trans>
                  </span>
                  <ReadyToAssignHelpPopover
                    budgetId={budgetId}
                    month={currentMonth}
                    triggerClassName="h-3.5 w-3.5 text-muted-foreground/60"
                  />
                </div>
                <PlanningAnimatedNumber
                  value={readyToAssign}
                  formatter={formatAmount}
                  className={cn(
                    'mt-1 block text-sm font-semibold leading-none tabular-nums sm:text-base',
                    rtaTone.value
                  )}
                  data-testid="ready-to-assign-value"
                />
              </div>
              <div className={cn('flex items-center border-l pl-1.5 pr-1', rtaTone.divider)}>
                <AssignDropdown
                  readyToAssign={readyToAssign}
                  currentMonth={currentMonth}
                  budgetId={budgetId}
                  budgetData={budgetRows}
                  goals={goals}
                  globalLocalizer={globalLocalizer}
                  variant={assignDropdownVariant}
                />
              </div>
            </div>

            {extraContent ? (
              <div
                className={cn(
                  stackedHeader
                    ? 'w-full'
                    : 'ml-auto flex shrink-0 items-center justify-end gap-1.5'
                )}
              >
                {extraContent}
              </div>
            ) : null}
          </div>

          {/* Bottom zone — search + view controls */}
          <SearchAndFilterControls
            searchTerm={controls.searchTerm}
            onSearchChange={controls.onSearchChange}
            viewMenu={controls.viewMenu}
            collapsedGroups={controls.collapsedGroups}
            onToggleAllGroups={controls.onToggleAllGroups}
            hideSearch={hideSearch}
            hideCollapseButton={hideCollapseButton}
            hideFilter={!showFilter}
            onResetOrder={controls.onResetOrder}
            hideResetOrder={hideResetOrder || !controls.onResetOrder}
            disableSticky
            inlineFilterOnDesktop
            filterTrailing={
              (showAddCategoryGroupButton && controls.onAddCategoryGroup) || onToggleReorderMode ? (
                <>
                  {showAddCategoryGroupButton && controls.onAddCategoryGroup ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={controls.onAddCategoryGroup}
                      className="size-8 shrink-0 rounded-full border-border/70 bg-card/50 text-foreground shadow-none hover:bg-muted/60"
                      aria-label={t`Add Category Group`}
                      title={t`Add Category Group`}
                    >
                      <Plus className="size-4" />
                    </Button>
                  ) : null}
                  {onToggleReorderMode ? (
                    <Button
                      type="button"
                      variant={reorderMode ? 'default' : 'outline'}
                      size="icon"
                      onClick={onToggleReorderMode}
                      className={cn(
                        'size-8 shrink-0 rounded-full shadow-none',
                        !reorderMode &&
                          'border-border/70 bg-card/50 text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                      )}
                      aria-pressed={reorderMode}
                      aria-label={reorderMode ? t`Done reordering` : t`Reorder categories`}
                      title={reorderMode ? t`Done reordering` : t`Reorder categories`}
                    >
                      {reorderMode ? (
                        <Check className="size-4" />
                      ) : (
                        <ArrowUpDown className="size-3.5" />
                      )}
                    </Button>
                  ) : null}
                </>
              ) : null
            }
            extraButtons={
              <>
                {onToggleTargetColumn ? (
                  <Button
                    variant={showTargetColumn ? 'default' : 'outline'}
                    size="sm"
                    onClick={onToggleTargetColumn}
                    className={cn(
                      'h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs',
                      !showTargetColumn && 'text-muted-foreground'
                    )}
                    title={showTargetColumn ? t`Hide target column` : t`Show target column`}
                    aria-pressed={showTargetColumn}
                  >
                    <Target className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">
                      <Trans>Target</Trans>
                    </span>
                  </Button>
                ) : null}
                {hasHiddenCategories && onToggleHiddenCategories ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onToggleHiddenCategories}
                    className="h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground"
                    title={
                      showHiddenCategories ? t`Hide hidden categories` : t`Show hidden categories`
                    }
                    aria-pressed={showHiddenCategories}
                  >
                    {showHiddenCategories ? (
                      <>
                        <EyeOff className="h-3.5 w-3.5" />
                        <Trans>Hide hidden</Trans>
                      </>
                    ) : (
                      <>
                        <Eye className="h-3.5 w-3.5" />
                        <Trans>Show hidden</Trans>
                      </>
                    )}
                  </Button>
                ) : null}
              </>
            }
          />
        </div>
      </div>
    </div>
  );
}
