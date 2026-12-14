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
  const showHiddenCategories = useUiStore((state) => state.showHiddenCategories);
  const setShowHiddenCategories = useUiStore((state) => state.setShowHiddenCategories);

  const [contextOpen, setContextOpen] = useState(false);
  const [reorderMode, setReorderMode] = useState(false);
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
    <div className="flex h-[calc(100dvh-6rem)] flex-col px-2 py-2">
      <FirstStepsCard
        className="mb-3 shrink-0"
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
          {/* Bottom room: the last row scrolls clear of the floating View context button. */}
          <div data-budget-scroll-container className="h-full overflow-y-auto pb-36">
            <BudgetTable
              layoutVariant="mobile-table"
              rawRows={budgetData || []}
              goals={goalsData || []}
              globalLocalizer={globalLocalizer}
              budgetId={budgetId}
              disableDragAndReorder={!reorderMode}
              disableSwipe={reorderMode}
              enableLongPressSelection={!reorderMode}
              onSelectionChange={handleSelectionChange}
              focusCategoryId={focusCategoryId}
              onHideCategory={(item) => hideCategory(item.categoryId)}
              showHiddenCategories={showHiddenCategories}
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
                    showFilter
                    showAddCategoryGroupButton
                    reorderMode={reorderMode}
                    onToggleReorderMode={() => setReorderMode((active) => !active)}
                    hideResetOrder
                    stackedHeader
                    showHiddenCategories={showHiddenCategories}
                    onToggleHiddenCategories={() => setShowHiddenCategories(!showHiddenCategories)}
                    hasHiddenCategories={hasHiddenCategories}
                    extraContent={
                      <div className="flex w-full items-center justify-between">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-9 shrink-0"
                          aria-label={t`Previous month`}
                          onClick={() => navigateMonth('prev')}
                        >
                          <ChevronLeft className="size-4" />
                        </Button>
                        <MonthPickerPopover
                          value={currentMonth}
                          onChange={setCurrentMonth}
                          labelFormat="MMM yyyy"
                          triggerClassName="justify-center text-sm font-semibold"
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-9 shrink-0"
                          aria-label={t`Next month`}
                          onClick={() => navigateMonth('next')}
                        >
                          <ChevronRight className="size-4" />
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

      {!walkthroughOpen && !reorderMode && (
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
