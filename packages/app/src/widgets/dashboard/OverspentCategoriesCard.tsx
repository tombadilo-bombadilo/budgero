import { Trans } from '@lingui/react/macro';
import { AlertTriangle, ArrowRight, PartyPopper } from 'lucide-react';
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';

import type { GetMonthlyBudgetRow } from '@budgero/core/browser';
import { useMonthlyBudget } from '@entities/budget/api/useMonthlyBudget';
import {
  useActivityDeltas,
  useActivityVisibilityOptions,
} from '@features/budget-planning/lib/useActivityVisibilityOptions';
import { ActivityVisibilityCheckboxes } from '@features/budget-planning/ui/ActivityVisibilityCheckboxes';
import { focusCategoryNavState } from '@shared/hooks/useFocusCategoryFromNavState';
import { formatMaskedMilli } from '@shared/lib/privacy/mask-numbers';
import { useUiStore } from '@shared/store/useUiStore';
import { Badge } from '@shared/ui/badge';
import { Button } from '@shared/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@shared/ui/card';

interface OverspentCategory {
  id: number;
  name: string;
  available: number;
}

export function OverspentCategoriesCard() {
  const navigate = useNavigate();
  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const globalLocalizer = useUiStore((state) => state.globalLocalizer);
  const currentMonth = useUiStore((state) => state.currentMonth);
  const privacyMaskNumbers = useUiStore((state) => state.privacyMaskNumbers);

  const budgetId = selectedBudget?.ID || 0;
  const { data: budgetRows = [] } = useMonthlyBudget(currentMonth, budgetId);
  const { includeScheduledTransactions, includeRecurrentTransactions } =
    useActivityVisibilityOptions();
  const activityDeltaByCategory = useActivityDeltas(
    budgetId,
    currentMonth,
    includeScheduledTransactions,
    includeRecurrentTransactions
  );

  const overspent = useMemo((): OverspentCategory[] => {
    return budgetRows
      .filter((row: GetMonthlyBudgetRow) => (row.CategoryID || 0) > 0)
      .map((row: GetMonthlyBudgetRow) => ({
        id: row.CategoryID,
        name: row.Category,
        available: (row.Available || 0) + (activityDeltaByCategory.get(row.CategoryID) ?? 0),
      }))
      .filter((category) => category.available < 0)
      .sort((a, b) => a.available - b.available)
      .slice(0, 6);
  }, [budgetRows, activityDeltaByCategory]);

  const goToCategory = (categoryId?: number) => {
    void navigate('/budgeting', { state: focusCategoryNavState(categoryId) });
  };

  return (
    <Card className="h-full">
      <CardHeader className="space-y-2 pb-1">
        <CardTitle className="flex items-center gap-2 text-base font-semibold">
          <Trans>
            <AlertTriangle className="h-5 w-5 text-destructive" />
            Overspent categories
          </Trans>
        </CardTitle>
        <ActivityVisibilityCheckboxes />
      </CardHeader>
      <CardContent className="space-y-3">
        {overspent.length === 0 ? (
          <div className="flex items-center justify-between rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-sm text-success shadow-sm">
            <div className="flex items-center gap-2">
              <PartyPopper className="h-4 w-4 text-success" />
              <span>
                <Trans>No overspending — nice work!</Trans>
              </span>
            </div>
            <Badge variant="secondary" className="border-success/30 bg-success/20 text-success">
              ✓
            </Badge>
          </div>
        ) : (
          <div className="space-y-2">
            {overspent.map((category) => (
              <button
                key={category.id}
                type="button"
                onClick={() => goToCategory(category.id)}
                className="flex w-full items-center justify-between rounded-lg border border-destructive/20 border-l-4 border-l-destructive bg-destructive/5 px-4 py-2.5 text-left transition-colors hover:bg-destructive/10"
              >
                <span className="text-sm font-medium text-destructive">{category.name}</span>
                <span className="text-sm font-semibold text-destructive">
                  {formatMaskedMilli(
                    globalLocalizer,
                    Math.abs(category.available || 0),
                    privacyMaskNumbers
                  )}
                </span>
              </button>
            ))}
          </div>
        )}
      </CardContent>
      <CardFooter className="justify-end pt-0">
        <Button
          variant="ghost"
          size="sm"
          className="gap-2"
          onClick={() => goToCategory(overspent[0]?.id)}
          disabled={overspent.length === 0}
        >
          <Trans>
            Review budget
            <ArrowRight className="h-4 w-4" />
          </Trans>
        </Button>
      </CardFooter>
    </Card>
  );
}
