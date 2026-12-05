import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useEffect, useState, useRef } from 'react';
import { cn } from '@shared/lib/utils';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@shared/ui/button';
import { Avatar, AvatarFallback } from '@shared/ui/avatar';
import { Wallet, Undo2, Redo2, Eye, EyeOff } from 'lucide-react';
import { FeedbackIcon } from '@shared/ui/icons/feedback-icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@shared/ui/dropdown-menu';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@shared/ui/dialog';
import { ConnectivityStatus } from '@widgets/sync-status/ConnectivityStatus';
import { getBudgetIconComponent } from '@features/budget-management/model/icon-options';
import { useUiStore } from '@shared/store/useUiStore';
import type { Budget } from '@budgero/core/browser';
import BudgetWizard from '@features/budget-management';
import { EditBudgetForm } from '@features/budget-management/ui/EditBudgetForm';
import { DeleteBudgetButton } from '@features/budget-management/ui/DeleteBudgetButton';
import { WorkspaceBudgetList } from '@features/budget-management/ui/WorkspaceBudgetList';
import { useUndoStore } from '@shared/mutations/UndoStore';
import { toastError } from '@shared/lib/errors';
import { openQuackback } from '@features/feedback';
import { PageGuideButton } from '@features/page-guides';
import { useShowFirstStepsMenuItems } from '@features/first-steps';
import { IS_SELF_HOSTABLE_BUILD } from '@shared/lib/env';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@shared/ui/tooltip';
import { toast } from 'sonner';
import {
  clearStoredDefaultBudgetId,
  getStoredDefaultBudgetId,
} from '@shared/runtime/workspace-preferences';
import { useActiveSpace } from '@shared/runtime/runtime-provider';
import logoImg from '/logo_144.png';

export function MobileTopBar() {
  const { t } = useLingui();

  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const privacyMaskNumbers = useUiStore((state) => state.privacyMaskNumbers);
  const togglePrivacyMaskNumbers = useUiStore((state) => state.togglePrivacyMaskNumbers);
  const mobileBudgetLayout = useUiStore((state) => state.mobileBudgetLayout);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const compressForTightMobile =
    mobileBudgetLayout === 'tight' &&
    (pathname === '/budgeting' ||
      pathname.startsWith('/budgeting/') ||
      pathname === '/accounts' ||
      pathname.startsWith('/accounts/'));
  const activeSpace = useActiveSpace();
  const canManageBudgets = activeSpace?.role === 'owner';
  const setCommandPaletteOpen = useUiStore((state) => state.setCommandPaletteOpen);
  // On the Budget page while the first steps are hidden: "Show first steps".
  const guideMenuItems = useShowFirstStepsMenuItems();

  const [budgetDropdownOpen, setBudgetDropdownOpen] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [isCreateDialogWide, setIsCreateDialogWide] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [selectedBudgetForEdit, setSelectedBudgetForEdit] = useState<Budget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const feedbackEnabled = !IS_SELF_HOSTABLE_BUILD;

  const canUndo = useUndoStore((s) => s.canUndo());
  const canRedo = useUndoStore((s) => s.canRedo());
  const undo = useUndoStore((s) => s.undo);
  const redo = useUndoStore((s) => s.redo);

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

  const getBudgetIcon = (badgeIcon: string) => {
    const Icon = getBudgetIconComponent(badgeIcon);
    return Icon ? <Icon className="h-4 w-4" /> : null;
  };

  const handleDeleteSuccess = () => {
    if (selectedBudgetForEdit && selectedBudgetForEdit.ID === getStoredDefaultBudgetId()) {
      clearStoredDefaultBudgetId();
    }
    setEditDialogOpen(false);
    setBudgetDropdownOpen(false);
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
      setBudgetDropdownOpen(false);
      toast.success(t`Budget created`, {
        description: createdBudget
          ? t`Switched to "${createdBudget.Name}".`
          : t`Switched to your new budget.`,
      });
      void navigate('/', { replace: true });
    },
    [navigate, t]
  );

  // Expose top bar height via CSS variable for layout sizing
  const topBarRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = topBarRef.current || document.querySelector<HTMLElement>('[data-mobile-top-bar]');
    if (!el) return;
    const applyVar = () => {
      const rect = el.getBoundingClientRect();
      const h = Math.round(rect.height || (el as HTMLElement).offsetHeight || 0);
      if (h > 0) {
        document.documentElement.style.setProperty('--app-topbar-height', `${h}px`);
      }
    };
    applyVar();
    let ro: ResizeObserver | null = null;
    try {
      ro = new ResizeObserver(() => applyVar());
      ro.observe(el);
    } catch {
      /* no-op: ResizeObserver unsupported */
    }
    window.addEventListener('resize', applyVar);
    return () => {
      window.removeEventListener('resize', applyVar);
      ro?.disconnect();
    };
  }, []);

  return (
    <>
      {/* Top Bar */}
      <div
        ref={topBarRef}
        className={cn(
          'sticky top-0 z-50 grid grid-cols-[1fr_auto_1fr] items-center border-b bg-card relative',
          compressForTightMobile ? 'px-3 py-1.5' : 'px-4 py-3'
        )}
        data-mobile-top-bar
        data-compact={compressForTightMobile ? 'true' : undefined}
      >
        {/* Left: Budget selector and sync status */}
        <div className={cn('flex items-center justify-start', compressForTightMobile ? 'gap-1' : 'gap-2')}>
          {/* Budget Selector with full management functionality */}
          <DropdownMenu open={budgetDropdownOpen} onOpenChange={setBudgetDropdownOpen}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className={cn(
                  'rounded-full p-0',
                  compressForTightMobile ? 'h-8 w-8' : 'h-10 w-10'
                )}
              >
                {selectedBudget ? (
                  <div
                    className={cn(
                      'flex aspect-square items-center justify-center rounded-full bg-primary text-primary-foreground',
                      compressForTightMobile ? 'h-7' : 'h-8'
                    )}
                  >
                    {getBudgetIcon(selectedBudget.BadgeIcon) || <Wallet className="h-4 w-4" />}
                  </div>
                ) : (
                  <Avatar className={cn(compressForTightMobile ? 'h-7 w-7' : 'h-8 w-8')}>
                    <AvatarFallback>
                      <Wallet className="h-4 w-4" />
                    </AvatarFallback>
                  </Avatar>
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-[280px] p-2">
              <WorkspaceBudgetList
                variant="popover"
                onItemSelected={() => setBudgetDropdownOpen(false)}
                onEditBudget={(budget) => {
                  setSelectedBudgetForEdit(budget);
                  setEditDialogOpen(true);
                }}
                onCreateBudget={() => setCreateDialogOpen(true)}
              />
            </DropdownMenuContent>
          </DropdownMenu>
          <PageGuideButton
            iconOnly
            className={cn('rounded-full', compressForTightMobile ? 'h-8 w-8' : 'h-9 w-9')}
            extraItems={guideMenuItems}
          />
          <ConnectivityStatus className="ml-auto" />
        </div>

        {/* Center: Logo */}
        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 transition focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            aria-label={t`Open command menu`}
          >
            <img
              src={logoImg}
              alt={t`Logo`}
              className={cn(
                'rounded-full shadow-sm',
                compressForTightMobile ? 'h-7 w-7' : 'h-10 w-10'
              )}
            />
          </button>
        </div>

        {/* Right: Actions */}
        <div className="flex items-center justify-end gap-1">
          <TooltipProvider>
            <div className={cn('flex items-center', compressForTightMobile ? 'pr-2' : 'pr-4')}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant={privacyMaskNumbers ? 'default' : 'ghost'}
                    size="icon"
                    className="h-8 w-6 mr-1"
                    onClick={togglePrivacyMaskNumbers}
                    title={privacyMaskNumbers ? t`Disable privacy mode` : t`Enable privacy mode`}
                    aria-label={
                      privacyMaskNumbers ? t`Disable privacy mode` : t`Enable privacy mode`
                    }
                  >
                    {privacyMaskNumbers ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <Trans>Privacy mode</Trans>
                </TooltipContent>
              </Tooltip>
              {feedbackEnabled && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-6 mr-1"
                  onClick={openQuackback}
                  title={t`Send feedback`}
                  aria-label={t`Send feedback`}
                >
                  <FeedbackIcon className="h-4 w-4" />
                </Button>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn('h-8 w-6', compressForTightMobile ? 'mr-1' : 'mr-3')}
                    disabled={!canUndo}
                    onClick={() => {
                      undo().catch((error: unknown) =>
                        toastError(t`Failed to undo last action`, error)
                      );
                    }}
                  >
                    <Undo2 className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <Trans>Undo</Trans>
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-6"
                    disabled={!canRedo}
                    onClick={() => {
                      redo().catch((error: unknown) => toastError(t`Failed to redo action`, error));
                    }}
                  >
                    <Redo2 className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <Trans>Redo</Trans>
                </TooltipContent>
              </Tooltip>
            </div>
          </TooltipProvider>
        </div>
      </div>

      {/* Edit Budget Dialog */}
      {canManageBudgets && selectedBudgetForEdit && (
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
                setBudgetDropdownOpen(false);
                setSelectedBudgetForEdit(null);
              }}
              onError={setError}
              onClose={() => {
                setEditDialogOpen(false);
                setSelectedBudgetForEdit(null);
              }}
            />

            <div className="flex items-center justify-between gap-2 mt-6 pt-6 border-t">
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
      )}

      {canManageBudgets && (
        <Dialog
          open={createDialogOpen}
          onOpenChange={(open) => {
            if (!open && useUiStore.getState().isBudgetImporting) return;
            setCreateDialogOpen(open);
            if (!open) setBudgetDropdownOpen(false);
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
            <BudgetWizard
              onCreated={handleBudgetCreated}
              onWideLayoutChange={setIsCreateDialogWide}
            />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
