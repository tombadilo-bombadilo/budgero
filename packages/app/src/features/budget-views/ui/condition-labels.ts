import { useLingui } from '@lingui/react/macro';
import { useMemo } from 'react';
import type { BudgetViewCondition } from '@features/budget-views/lib/budget-views';

/** Menu names of the built-in views, and their one-line descriptions. */
export function useBudgetViewConditionLabels(): Record<
  BudgetViewCondition,
  { name: string; hint: string }
> {
  const { t } = useLingui();
  return useMemo(
    () => ({
      all: { name: t`All categories`, hint: t`Every category` },
      available: { name: t`Money available`, hint: t`Available is more than zero` },
      overspent: { name: t`Overspent`, hint: t`Available is below zero` },
      activity: { name: t`Activity this month`, hint: t`Money was spent or received this month` },
      assigned: { name: t`Assigned this month`, hint: t`Money was assigned this month` },
      underfunded: { name: t`Underfunded goals`, hint: t`A goal still needs money` },
      overfunded: { name: t`Overfunded goals`, hint: t`A goal has more than it needs` },
    }),
    [t]
  );
}
