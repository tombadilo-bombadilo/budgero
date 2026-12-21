import { Trans, useLingui } from '@lingui/react/macro';
import React, { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { Eye, EyeOff, Home, Plus, Search } from 'lucide-react';
import { FeedbackIcon } from '@shared/ui/icons/feedback-icon';
import { SidebarTrigger } from '@shared/ui/sidebar';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@shared/ui/breadcrumb';
import { Button } from '@shared/ui/button';
import { ConnectivityStatus } from '@widgets/sync-status/ConnectivityStatus';
import { openQuackback } from '@features/feedback';
import { PageGuideButton } from '@features/page-guides';
import { useShowFirstStepsMenuItems } from '@features/first-steps';
import { getKeyboardShortcutLabels } from '@shared/lib/keyboard-shortcuts';

import { useUiStore } from '@shared/store/useUiStore';
import { triggerAddTransaction, triggerCommandPalette } from './desktop-shell.utils';
import { KeyboardShortcutsDialog } from './KeyboardShortcutsDialog';
import type { BreadcrumbItem as BreadcrumbItemType } from './types';

interface HeaderBarProps {
  breadcrumbs: BreadcrumbItemType[];
}

export const HeaderBar = React.memo(function HeaderBar({ breadcrumbs }: HeaderBarProps) {
  const { t } = useLingui();

  const privacyMaskNumbers = useUiStore((state) => state.privacyMaskNumbers);
  const togglePrivacyMaskNumbers = useUiStore((state) => state.togglePrivacyMaskNumbers);
  const shortcuts = getKeyboardShortcutLabels();
  // On the Budget page while the first steps are hidden: "Show first steps".
  const guideMenuItems = useShowFirstStepsMenuItems();

  // Labels follow the bar's own width, not the window's: an open sidebar takes
  // 256 px of it, and the page path must stay on one line (German is the
  // longest). "Add Transaction" keeps its text the longest.
  return (
    <div className="@container/topbar sticky top-0 z-30 bg-background/80 backdrop-blur border-b">
      <div className="flex items-center justify-between gap-2 p-3">
        <div className="flex min-w-0 items-center gap-2">
          <SidebarTrigger />
          <Breadcrumb className="min-w-0 overflow-hidden">
            <BreadcrumbList className="flex-nowrap whitespace-nowrap">
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <Link to="/dashboard" className="inline-flex items-center gap-1">
                    <Home className="h-3.5 w-3.5" />
                    <span>
                      <Trans>Home</Trans>
                    </span>
                  </Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              {breadcrumbs.map((c) => (
                <Fragment key={c.href}>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem>
                    {c.last ? (
                      <BreadcrumbPage>{c.label}</BreadcrumbPage>
                    ) : (
                      <BreadcrumbLink asChild>
                        <Link to={c.href}>{c.label}</Link>
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                </Fragment>
              ))}
            </BreadcrumbList>
          </Breadcrumb>
          <PageGuideButton
            className="h-7 shrink-0 px-2 [&>span]:hidden @min-[82rem]/topbar:[&>span]:inline"
            extraItems={guideMenuItems}
          />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            className="gap-2"
            onClick={triggerAddTransaction}
            title={t`Add transaction (${shortcuts.addTransaction})`}
            aria-label={t`Add transaction`}
          >
            <Plus className="h-4 w-4" />
            <span className="hidden @6xl/topbar:inline">
              <Trans>Add Transaction</Trans>
            </span>
            <kbd className="pointer-events-none hidden h-5 select-none items-center gap-1 rounded border border-primary-foreground/30 px-1.5 font-mono text-[0.625rem] font-medium opacity-80 @min-[90rem]/topbar:flex">
              {shortcuts.addTransaction}
            </kbd>
          </Button>
          <Button
            variant={privacyMaskNumbers ? 'default' : 'outline'}
            size="sm"
            className="gap-2"
            onClick={togglePrivacyMaskNumbers}
            title={privacyMaskNumbers ? t`Disable privacy mode` : t`Enable privacy mode`}
            aria-label={privacyMaskNumbers ? t`Disable privacy mode` : t`Enable privacy mode`}
          >
            {privacyMaskNumbers ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            <span className="hidden @min-[82rem]/topbar:inline">
              <Trans>Privacy</Trans>
            </span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-2 text-muted-foreground"
            onClick={openQuackback}
            title={t`Send feedback`}
            aria-label={t`Send feedback`}
          >
            <FeedbackIcon className="h-4 w-4" />
            <span className="hidden @min-[82rem]/topbar:inline">
              <Trans>Feedback</Trans>
            </span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-2 text-muted-foreground"
            onClick={triggerCommandPalette}
            title={t`Search (${shortcuts.search})`}
          >
            <Search className="h-4 w-4" />
            <span className="hidden @min-[82rem]/topbar:inline">
              <Trans>Search</Trans>
            </span>
            <kbd className="pointer-events-none hidden h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[0.625rem] font-medium opacity-100 sm:flex">
              {shortcuts.search}
            </kbd>
          </Button>
          <KeyboardShortcutsDialog />
          <ConnectivityStatus />
        </div>
      </div>
    </div>
  );
});
