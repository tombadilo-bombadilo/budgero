import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useEffect, useState, useRef } from 'react';
import { cn } from '@shared/lib/utils';
import { useLocation } from 'react-router-dom';
import { Button } from '@shared/ui/button';
import { Avatar, AvatarFallback } from '@shared/ui/avatar';
import { Wallet, Undo2, Redo2, Eye, EyeOff } from 'lucide-react';
import { FeedbackIcon } from '@shared/ui/icons/feedback-icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@shared/ui/dropdown-menu';
import { ConnectivityStatus } from '@widgets/sync-status/ConnectivityStatus';
import { getBudgetIconComponent } from '@features/budget-management/model/icon-options';
import { useUiStore } from '@shared/store/useUiStore';
import { WorkspaceBudgetList } from '@features/budget-management/ui/WorkspaceBudgetList';
import { useUndoStore } from '@shared/mutations/UndoStore';
import { toastError } from '@shared/lib/errors';
import { openQuackback } from '@features/feedback';
import { PageGuideButton } from '@features/page-guides';
import { useShowFirstStepsMenuItems } from '@features/first-steps';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@shared/ui/tooltip';

import { useBudgetManagementDialogs } from '@features/budget-management/ui/useBudgetManagementDialogs';
import logoImg from '/logo_144.png';

export function MobileTopBar() {
  const { t } = useLingui();

  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const privacyMaskNumbers = useUiStore((state) => state.privacyMaskNumbers);
  const togglePrivacyMaskNumbers = useUiStore((state) => state.togglePrivacyMaskNumbers);
  const mobileBudgetLayout = useUiStore((state) => state.mobileBudgetLayout);
  const { pathname } = useLocation();
  const compressForTightMobile =
    mobileBudgetLayout === 'tight' &&
    (pathname === '/budgeting' ||
      pathname.startsWith('/budgeting/') ||
      pathname === '/accounts' ||
      pathname.startsWith('/accounts/'));
  const setCommandPaletteOpen = useUiStore((state) => state.setCommandPaletteOpen);
  // On the Budget page while the first steps are hidden: "Show first steps".
  const guideMenuItems = useShowFirstStepsMenuItems();

  const [budgetDropdownOpen, setBudgetDropdownOpen] = useState(false);
  const closeBudgetDropdown = useCallback(() => setBudgetDropdownOpen(false), []);
  const { openEditBudget, openCreateBudget, createDialog, editDialog } =
    useBudgetManagementDialogs(closeBudgetDropdown);

  const canUndo = useUndoStore((s) => s.canUndo());
  const canRedo = useUndoStore((s) => s.canRedo());
  const undo = useUndoStore((s) => s.undo);
  const redo = useUndoStore((s) => s.redo);

  const getBudgetIcon = (badgeIcon: string) => {
    const Icon = getBudgetIconComponent(badgeIcon);
    return Icon ? <Icon className="h-4 w-4" /> : null;
  };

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
        <div
          className={cn(
            'flex items-center justify-start',
            compressForTightMobile ? 'gap-1' : 'gap-2'
          )}
        >
          {/* Budget Selector with full management functionality */}
          <DropdownMenu open={budgetDropdownOpen} onOpenChange={setBudgetDropdownOpen}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className={cn('rounded-full p-0', compressForTightMobile ? 'h-8 w-8' : 'h-10 w-10')}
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
                onEditBudget={openEditBudget}
                onCreateBudget={openCreateBudget}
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
      {editDialog}

      {createDialog}
    </>
  );
}
