import { WorkspaceBudgetList } from '@features/budget-management/ui/WorkspaceBudgetList';
import { useBudgetManagementDialogs } from './useBudgetManagementDialogs';

export function BudgetSwitcher() {
  const { openEditBudget, openCreateBudget, createDialog, editDialog } =
    useBudgetManagementDialogs();

  return (
    <div className="space-y-4 border-b border-border p-3" data-testid="budget-switcher">
      <WorkspaceBudgetList
        variant="sidebar"
        onEditBudget={openEditBudget}
        onCreateBudget={openCreateBudget}
      />

      {createDialog}

      {editDialog}
    </div>
  );
}
