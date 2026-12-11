import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import type { Budget } from '@budgero/core/browser';
import { cn } from '@shared/lib/utils';
import { Button } from '@shared/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@shared/ui/dialog';
import { useUiStore } from '@shared/store/useUiStore';
import {
  clearStoredDefaultBudgetId,
  getStoredDefaultBudgetId,
} from '@shared/runtime/workspace-preferences';
import { useActiveSpace } from '@shared/runtime/runtime-provider';
import BudgetWizard from './BudgetWizard';
import { EditBudgetForm } from './EditBudgetForm';
import { DeleteBudgetButton } from './DeleteBudgetButton';

/**
 * The "Manage Budget" and "Create New Budget" dialogs behind a budget list
 * (sidebar switcher, mobile top bar). Only space owners get them.
 *
 * `onFinished` runs when a budget was updated, deleted or created, and when
 * the create dialog closes; the mobile top bar closes its menu there.
 */
export function useBudgetManagementDialogs(onFinished?: () => void) {
  const { t } = useLingui();

  const navigate = useNavigate();
  const activeSpace = useActiveSpace();
  const canManageBudgets = activeSpace?.role === 'owner';

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [isCreateDialogWide, setIsCreateDialogWide] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [selectedBudgetForEdit, setSelectedBudgetForEdit] = useState<Budget | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Close dialogs when permissions change - defer to avoid synchronous cascade
  useEffect(() => {
    if (!canManageBudgets) {
      const id = requestAnimationFrame(() => {
        setCreateDialogOpen(false);
        setEditDialogOpen(false);
        setSelectedBudgetForEdit(null);
      });
      return () => cancelAnimationFrame(id);
    }
  }, [canManageBudgets]);

  const handleDeleteSuccess = () => {
    if (selectedBudgetForEdit && selectedBudgetForEdit.ID === getStoredDefaultBudgetId()) {
      clearStoredDefaultBudgetId();
    }
    setEditDialogOpen(false);
    onFinished?.();
    setSelectedBudgetForEdit(null);
    // Radix Dialog sets pointer-events:none on <body> while open. When the
    // component tree unmounts before Radix can clean up (e.g. StartupController
    // swaps the view after deleting the last budget), the style is left behind
    // and the page becomes unresponsive. Remove it explicitly.
    document.body.style.removeProperty('pointer-events');
    void navigate('/', { replace: true });
  };

  const handleBudgetCreated = useCallback(
    (_budgetId: number) => {
      const createdBudget = useUiStore.getState().selectedBudget;
      setCreateDialogOpen(false);
      onFinished?.();
      toast.success(t`Budget created`, {
        description: createdBudget
          ? t`Switched to "${createdBudget.Name}".`
          : t`Switched to your new budget.`,
      });
      void navigate('/', { replace: true });
    },
    [navigate, t, onFinished]
  );

  const openEditBudget = (budget: Budget) => {
    setSelectedBudgetForEdit(budget);
    setEditDialogOpen(true);
  };

  const openCreateBudget = () => setCreateDialogOpen(true);

  const createDialog = canManageBudgets && (
    <Dialog
      open={createDialogOpen}
      onOpenChange={(open) => {
        if (!open && useUiStore.getState().isBudgetImporting) return;
        setCreateDialogOpen(open);
        if (!open) onFinished?.();
      }}
    >
      <DialogContent
        className={cn(
          'max-h-[calc(100dvh-2rem)] overflow-x-hidden overflow-y-auto p-2 sm:p-4',
          isCreateDialogWide && 'w-[95vw] sm:max-w-3xl md:max-w-5xl lg:max-w-6xl xl:max-w-7xl'
        )}
      >
        <DialogTitle className="sr-only">Create New Budget</DialogTitle>
        <DialogDescription className="sr-only">
          <Trans>Set up a new budget to track your finances</Trans>
        </DialogDescription>
        <BudgetWizard onCreated={handleBudgetCreated} onWideLayoutChange={setIsCreateDialogWide} />
      </DialogContent>
    </Dialog>
  );

  const editDialog = canManageBudgets && selectedBudgetForEdit && (
    <Dialog
      open={editDialogOpen}
      onOpenChange={(open) => {
        setEditDialogOpen(open);
        if (!open) setSelectedBudgetForEdit(null);
      }}
    >
      <DialogContent>
        <DialogTitle>
          <Trans>Manage Budget</Trans>
        </DialogTitle>
        <DialogDescription>
          <Trans>Edit or delete your budget</Trans>
        </DialogDescription>

        {error && (
          <div className="rounded-md bg-destructive-foreground/10 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        )}

        <EditBudgetForm
          budget={selectedBudgetForEdit}
          onUpdated={() => {
            setEditDialogOpen(false);
            onFinished?.();
            setSelectedBudgetForEdit(null);
          }}
          onError={setError}
          onClose={() => {
            setEditDialogOpen(false);
            setSelectedBudgetForEdit(null);
          }}
        />

        <div className="mt-6 flex items-center justify-between gap-2 border-t pt-6">
          <DeleteBudgetButton
            budget={selectedBudgetForEdit}
            onDeleted={handleDeleteSuccess}
            onError={setError}
          />
          <Button type="submit" form="budget-form" variant="default">
            <Trans>Update Budget</Trans>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  return { openEditBudget, openCreateBudget, createDialog, editDialog };
}
