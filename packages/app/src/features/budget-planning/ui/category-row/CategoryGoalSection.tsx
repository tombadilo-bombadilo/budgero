import { GoalSection } from '@features/goal-management';
import type { BudgetRow } from '@features/budget-planning/lib/budget-transforms';
import { useMaskedLocalizer } from '@shared/lib/privacy/useMaskedLocalizer';

export interface CategoryGoalSectionProps {
  item: BudgetRow;
  globalLocalizer: Intl.NumberFormat;
  selectedBudgetId: number;
  currentMonth: string;
}

/** The compact goal section in the expanded area of the card and table layouts. */
export function CategoryGoalSection({
  item,
  globalLocalizer,
  selectedBudgetId,
  currentMonth,
}: CategoryGoalSectionProps) {
  const maskedLocalizer = useMaskedLocalizer(globalLocalizer);

  return (
    <GoalSection
      categoryId={item.categoryId}
      categoryName={item.name}
      budgetId={selectedBudgetId}
      finances={{
        available: item.available,
        assigned: item.assigned,
        activity: item.activity,
      }}
      currentMonth={currentMonth}
      formatter={maskedLocalizer}
      compact
    />
  );
}
