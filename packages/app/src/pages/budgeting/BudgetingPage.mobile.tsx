import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useMemo, useState } from 'react';
import { Card, CardContent } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import MonthPickerPopover from '@shared/ui/MonthPickerPopover';
import { useUiStore } from '@shared/store/useUiStore';
import { useMonthlyBudget, useReadyToAssign } from '@entities/budget/api/useMonthlyBudget';
import { useGoalsForMonth } from '@entities/goal/api/useGoals';
import { BudgetTable } from '@features/budget-planning/ui/BudgetTable';
import { BudgetToolbar } from '@features/budgeting/ui/BudgetToolbar';
import { BudgetContextPanel } from '@features/budgeting/ui/BudgetContextPanel';
import { transformBudgetRows } from '@features/budget-planning/lib/budget-transforms';
import { useHideCategory } from '@features/category-management/api/useHideCategory';
import { ChevronLeft, ChevronRight, BarChart3 } from 'lucide-react';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@shared/ui/drawer';
import { cn } from '@shared/lib/utils';
import { useFocusCategoryFromNavState } from '@shared/hooks/useFocusCategoryFromNavState';
import { useClearCategorySelectionOnMount } from '@shared/hooks/useClearCategorySelectionOnMount';
import { useNavigateMonth } from '@shared/hooks/useNavigateMonth';
import { FirstStepsCard } from '@features/first-steps/ui/FirstStepsCard';
import { GoalWalkthroughHost } from '@features/first-steps/ui/GoalWalkthroughHost';
import { useGoalWalkthrough } from '@features/first-steps/model/goal-walkthrough';
import { useFormatMaskedMilli } from '@features/budget-planning/lib/useFormatMaskedMilli';
import { OPAQUE_CARD_SURFACE } from '@features/budget-planning/ui/mobile-table-columns';

export function BudgetingPageMobile() {
  const { t } = useLingui();

  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const globalLocalizer = useUiStore((state) => state.globalLocalizer);
  const currentMonth = useUiStore((state) => state.currentMonth);
  const setCurrentMonth = useUiStore((state) => state.setCurrentMonth);
  const selectedCategories = useUiStore((state) => state.selectedCategories);
  const compactMobileLayout = useUiStore((state) => state.compactMobileLayout);
  const mobileBudgetLayout = useUiStore((state) => state.mobileBudgetLayout);
  const showHiddenCategories = useUiStore((state) => state.showHiddenCategories);
  const setShowHiddenCategories = useUiStore((state) => state.setShowHiddenCategories);
  const isTightLayout = mobileBudgetLayout === 'tight';
  const useCompactChrome = isTightLayout || compactMobileLayout;

  const [contextOpen, setContextOpen] = useState(false);
  // The goal walkthrough's card sits where the Context button floats; the
  // button steps aside while the walkthrough runs and comes back after.
  const walkthroughOpen = useGoalWalkthrough().step !== 'closed';

  const focusCategoryId = useFocusCategoryFromNavState();

  useClearCategorySelectionOnMount();

  const budgetId = selectedBudget?.ID ?? 0;
  const {
    data: budgetData = [],
    isSuccess: budgetLoaded,
    isPlaceholderData: budgetIsPlaceholder,
  } = useMonthlyBudget(currentMonth, budgetId);
  // The goal of this month per category (a category can have one per timeframe).
  const { data: goalsData } = useGoalsForMonth(budgetId, currentMonth);
  const rta = useReadyToAssign(budgetId, currentMonth);
  const readyToAssign = rta.data ?? 0;
  // This month's real figures, not a loading default or last month's placeholder.
  const figuresSettled =
    rta.isSuccess && !rta.isPlaceholderData && budgetLoaded && !budgetIsPlaceholder;
  const formatAmount = useFormatMaskedMilli(globalLocalizer);
  const { hideCategory, hasHiddenCategories } = useHideCategory(budgetId);

  const transformedRows = useMemo(
    () => transformBudgetRows(budgetData || [], goalsData || [], currentMonth),
    [budgetData, goalsData, currentMonth]
  );

  const handleSelectionChange = useCallback((ids: number[]) => {
    if (ids.length === 0) {
      setContextOpen(false);
    }
  }, []);

  const navigateMonth = useNavigateMonth();

  if (!selectedBudget) {
    return (
      <div className="p-4">
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            <Trans>Select a budget to get started.</Trans>
          </CardContent>
        </Card>
      </div>
    );
  }

  const contextButtonLabel =
    selectedCategories.length > 0 ? t`Context (${selectedCategories.length})` : t`View context`;

  return (
    <div
      className={cn(
        'flex flex-col',
        isTightLayout
          ? 'h-[calc(100dvh-var(--app-topbar-height,4rem)-var(--mobile-bottom-nav-height,96px))] px-2 pt-2 pb-2'
          : 'h-[calc(100dvh-6rem)] p-4'
      )}
    >
      <FirstStepsCard
        className={cn('shrink-0', isTightLayout ? 'mb-2' : 'mb-3')}
        budgetId={budgetId}
        readyToAssign={readyToAssign}
        readyToAssignLabel={formatAmount(readyToAssign)}
        rows={budgetData || []}
        goals={goalsData}
        currentMonth={currentMonth}
        formatAmount={formatAmount}
        settled={figuresSettled}
        variant="bar"
      />
      <GoalWalkthroughHost
        rows={budgetData || []}
        goals={goalsData}
        currentMonth={currentMonth}
        formatAmount={formatAmount}
        variant="bar"
      />
      <Card className="flex-1 min-h-0 overflow-hidden py-0">
        <CardContent className="h-full px-0 overflow-hidden">
          {/* Bottom room: the last card scrolls clear of the floating View context button. */}
          <div
            className={cn(
              'h-full overflow-y-auto',
              isTightLayout
                ? 'pb-[calc(var(--mobile-bottom-nav-height,96px)+4.5rem)] scroll-pt-[var(--budget-chrome-offset,0px)]'
                : 'pb-36'
            )}
          >
            <BudgetTable
              rawRows={budgetData || []}
              goals={goalsData || []}
              globalLocalizer={globalLocalizer}
              budgetId={budgetId}
              enableLongPressSelection
              onSelectionChange={handleSelectionChange}
              focusCategoryId={focusCategoryId}
              onHideCategory={(item) => hideCategory(item.categoryId)}
              showHiddenCategories={showHiddenCategories}
              disableDragAndReorder={isTightLayout}
              renderToolbar={(controls) => (
                // Opaque: the toolbar's own background is see-through (blur).
                <div
                  className={cn('sticky top-0 z-30', OPAQUE_CARD_SURFACE)}
                  data-budget-sticky-header
                >
                  <BudgetToolbar
                    readyToAssign={readyToAssign}
                    readyToAssignSettled={figuresSettled}
                    globalLocalizer={globalLocalizer}
                    currentMonth={currentMonth}
                    budgetId={budgetId}
                    budgetRows={budgetData || []}
                    goals={goalsData || []}
                    controls={controls}
                    hideCollapseButton={false}
                    showFilter={!isTightLayout}
                    hideResetOrder
                    tight={isTightLayout}
                    compact={!isTightLayout && compactMobileLayout}
                    stackedHeader={!isTightLayout && !compactMobileLayout}
                    showHiddenCategories={showHiddenCategories}
                    onToggleHiddenCategories={() => setShowHiddenCategories(!showHiddenCategories)}
                    hasHiddenCategories={hasHiddenCategories}
                    extraContent={
                      <div
                        className={cn(
                          'flex items-center',
                          !useCompactChrome && 'w-full justify-between'
                        )}
                      >
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            'shrink-0',
                            isTightLayout ? 'h-7 w-7' : useCompactChrome ? 'h-6 w-6' : 'h-8 w-8'
                          )}
                          onClick={() => navigateMonth('prev')}
                        >
                          <ChevronLeft
                            className={cn(
                              useCompactChrome || isTightLayout ? 'h-3.5 w-3.5' : 'h-4 w-4'
                            )}
                          />
                        </Button>
                        <MonthPickerPopover
                          value={currentMonth}
                          onChange={setCurrentMonth}
                          labelFormat="MMM yyyy"
                          triggerClassName={cn(
                            useCompactChrome || isTightLayout
                              ? 'text-xs px-0.5'
                              : 'justify-center text-sm'
                          )}
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            'shrink-0',
                            isTightLayout ? 'h-7 w-7' : useCompactChrome ? 'h-6 w-6' : 'h-8 w-8'
                          )}
                          onClick={() => navigateMonth('next')}
                        >
                          <ChevronRight
                            className={cn(
                              useCompactChrome || isTightLayout ? 'h-3.5 w-3.5' : 'h-4 w-4'
                            )}
                          />
                        </Button>
                      </div>
                    }
                  />
                </div>
              )}
            />
          </div>
        </CardContent>
      </Card>

      {!walkthroughOpen && (
        <Button
          variant="default"
          size="lg"
          className={cn(
            'fixed left-1/2 z-40 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-full shadow-lg',
            contextOpen && 'pointer-events-none opacity-0'
          )}
          style={{ bottom: 'calc(var(--mobile-bottom-nav-height, 96px) + 0.5rem)' }}
          onClick={() => setContextOpen(true)}
        >
          <BarChart3 className="mr-2 h-4 w-4" />
          {contextButtonLabel}
        </Button>
      )}

      <Drawer open={contextOpen} onOpenChange={setContextOpen}>
        <DrawerContent className="h-[85vh] data-[vaul-drawer-direction=bottom]:max-h-[85vh] max-w-full px-0 pb-6">
          <DrawerHeader className="px-6 pt-2">
            <DrawerTitle>
              <Trans>Budget Context</Trans>
            </DrawerTitle>
          </DrawerHeader>
          <div className="h-full overflow-y-auto px-6 pt-2">
            <BudgetContextPanel
              budgetId={budgetId}
              currentMonth={currentMonth}
              readyToAssign={readyToAssign}
              globalLocalizer={globalLocalizer}
              selectedCategoryIds={selectedCategories.map((category) => category.ID)}
              transformedRows={transformedRows}
              monthsBack={4}
            />
          </div>
        </DrawerContent>
      </Drawer>
    </div>
  );
}
