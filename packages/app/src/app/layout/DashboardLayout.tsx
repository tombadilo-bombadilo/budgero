import { MobileBottomNav } from '@widgets/navigation/MobileBottomNav';
import { MobileTopBar } from '@widgets/navigation/MobileTopBar';
import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { AppErrorBoundary } from '@app/system/AppErrorBoundary';
import { useIsMobile } from '@shared/hooks/useIsMobile';
import { DesktopShell } from '@/app/layout/desktop-shell';
import { TrialEndingBanner } from '@features/subscription/ui/TrialEndingBanner';
import { UpdateAvailableBanner } from '@features/app-update/ui/UpdateAvailableBanner';
import { DemoBudgetBanner } from '@features/demo-budget/ui/DemoBudgetBanner';
import { cn } from '@shared/lib/utils';
import { CommandPalette } from '@widgets/command-palette/CommandPalette';
import { BankAutoSync, BankSyncStatusBanner } from '@features/bank-sync';
import { SchedulingGuideDialog } from '@features/transactions/ui/SchedulingGuideDialog';
import { ReconciledEditConfirmHost } from '@features/transactions/ui/reconciled-edit';
import { PageGuideHost } from '@features/page-guides';
import { CenteredLoader } from '@shared/ui/CenteredLoader';
import { UsableMarker } from '@/app/layout/UsableMarker';

export default function DashboardLayout() {
  const isMobile = useIsMobile();
  const { pathname } = useLocation();
  const page = (
    <AppErrorBoundary name="route" variant="section" resetKey={pathname}>
      {/* Pages are lazy chunks (router.tsx); the shell stays while one loads. */}
      <Suspense fallback={<CenteredLoader className="min-h-[60vh]" />}>
        <Outlet />
        <UsableMarker />
      </Suspense>
    </AppErrorBoundary>
  );

  return (
    <div className="flex min-h-screen flex-col relative">
      {/* Show early access banner at the very top */}

      {/* While the onboarding demo is open: "Start my own budget" */}
      <DemoBudgetBanner />

      {/* Trial-ending banner — shows in the last 2 days of the trial */}
      <TrialEndingBanner />

      {/* Self-host only: newer release available on the server's update check */}
      <UpdateAvailableBanner />

      {/* Bank sync / import progress for Sync now, Link, and auto-sync */}
      <BankSyncStatusBanner />

      {/* Global Command Palette */}
      <AppErrorBoundary name="command_palette" variant="hidden">
        <CommandPalette />
      </AppErrorBoundary>

      <BankAutoSync />
      <SchedulingGuideDialog />
      {/* "Change a reconciled amount?" for every amount edit entry point */}
      <ReconciledEditConfirmHost />
      {/* First-visit page guides and "How this works" */}
      <AppErrorBoundary name="page_guide" variant="hidden">
        <PageGuideHost />
      </AppErrorBoundary>

      {isMobile && <MobileTopBar />}
      <main className={cn('flex-1 bg-background', isMobile && 'overflow-auto')}>
        {isMobile ? page : <DesktopShell>{page}</DesktopShell>}
      </main>
      {isMobile ? <MobileBottomNav /> : null}
    </div>
  );
}
