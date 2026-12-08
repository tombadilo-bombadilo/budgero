import { Trans, useLingui } from '@lingui/react/macro';
import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@shared/ui/button';
import {
  Users,
  CreditCard,
  Gift,
  DollarSign,
  RefreshCw,
  MailQuestion,
  Send,
  Clock,
  Database,
  PieChart,
  ArrowRight,
  Wrench,
} from 'lucide-react';
import { useAdminApi } from '@features/admin/api/useAdminApi';
import { cn } from '@shared/lib/utils';
import { toast } from 'sonner';
import { IS_SELF_HOSTABLE_BUILD } from '@shared/lib/env';
import {
  AdminCard,
  AdminPage,
  KpiTile,
  TONE_CLASS,
  type Tone,
} from '@pages/admin/components/admin-ui';
import { RecentActivityCard } from '@pages/admin/RecentActivityCard';
import { formatUsd } from '@pages/admin/revenue.utils';
import SelfHostAdminDashboard from '@pages/admin/SelfHostAdminDashboard';
import StickinessAnalyticsSection from '@pages/admin/StickinessAnalyticsSection';
import SelfHostInstallsSection from '@pages/admin/SelfHostInstallsSection';
import SignupsSection from '@pages/admin/SignupsSection';
import RevenueSection from '@pages/admin/RevenueSection';
import ReleaseEmailSection from '@pages/admin/ReleaseEmailSection';
import type {
  AdminStats,
  ClerkSyncResult,
  FeedbackBroadcastResult,
  FeedbackBroadcastStatus,
} from '@features/admin/model/admin-dashboard';

export default function AdminDashboard() {
  const { t, i18n } = useLingui();
  const locale = i18n.locale || 'en';

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncingClerk, setSyncingClerk] = useState(false);
  const [clerkSyncResult, setClerkSyncResult] = useState<ClerkSyncResult | null>(null);
  const [feedbackStatus, setFeedbackStatus] = useState<FeedbackBroadcastStatus | null>(null);
  const [sendingFeedback, setSendingFeedback] = useState(false);
  const [feedbackResult, setFeedbackResult] = useState<FeedbackBroadcastResult | null>(null);
  const adminApi = useAdminApi();

  const loadStats = useCallback(async () => {
    try {
      setRefreshing(true);
      const data = await adminApi.getStats();
      setStats(data);
    } catch (error) {
      console.error('Failed to load admin stats:', error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [adminApi]);

  const handleSyncClerkUsers = useCallback(async () => {
    try {
      setSyncingClerk(true);
      const result: ClerkSyncResult = await adminApi.syncClerkUsers();
      setClerkSyncResult(result);
      toast.success(t`Clerk sync complete`, {
        description: t`Synced ${result.Synced ?? 0} users (${result.Created ?? 0} created, ${
          result.Migrated ?? 0
        } migrated, ${result.Updated ?? 0} updated).`,
      });
    } catch (error) {
      console.error('Failed to sync Clerk users:', error);
      toast.error(t`Clerk sync failed`, {
        description: t`Unable to sync Clerk users. Check server logs for details.`,
      });
    } finally {
      setSyncingClerk(false);
    }
  }, [adminApi, t]);

  const loadFeedbackStatus = useCallback(async () => {
    try {
      const status = await adminApi.getFeedbackBroadcastStatus();
      setFeedbackStatus(status);
    } catch (error) {
      console.error('Failed to load feedback broadcast status:', error);
    }
  }, [adminApi]);

  const handleSendFeedbackBroadcast = useCallback(async () => {
    if (!feedbackStatus) return;
    const confirmed = window.confirm(
      `Send the ${feedbackStatus.quarter} feedback email to ${feedbackStatus.eligible} active users?${
        feedbackStatus.dryRun ? ' (dry run — nothing actually sends)' : ''
      }`
    );
    if (!confirmed) return;
    try {
      setSendingFeedback(true);
      const result = await adminApi.sendFeedbackBroadcast();
      setFeedbackResult(result);
      toast.success(t`Feedback broadcast complete`, {
        description: t`Sent ${result.sent ?? 0} of ${result.eligible ?? 0}, failed ${
          result.failed ?? 0
        }${result.dryRun ? ' (dry run)' : ''}.`,
      });
      void loadFeedbackStatus();
    } catch (error) {
      console.error('Failed to send feedback broadcast:', error);
      toast.error(t`Feedback broadcast failed`, {
        description: t`Check server logs. Re-sending is safe — delivered users are skipped.`,
      });
    } finally {
      setSendingFeedback(false);
    }
  }, [adminApi, feedbackStatus, loadFeedbackStatus, t]);

  useEffect(() => {
    if (!IS_SELF_HOSTABLE_BUILD) {
      void loadStats();
      void loadFeedbackStatus();
    }
  }, [loadStats, loadFeedbackStatus]);

  // Early return for self-hostable build after all hooks
  if (IS_SELF_HOSTABLE_BUILD) {
    return <SelfHostAdminDashboard />;
  }

  if (loading && !stats) {
    return (
      <div className="mx-auto w-full max-w-7xl space-y-6 p-4 md:p-8" aria-busy="true">
        <div className="h-8 w-48 animate-pulse rounded-md bg-muted" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  const total = stats?.totalUsers ?? 0;
  const active = stats?.activeUsers ?? 0;
  const trials = stats?.trialUsers ?? 0;
  const paying = stats?.activeSubscriptions ?? stats?.paidUsers ?? 0;
  const founding = stats?.foundingMembers ?? 0;
  const beta = stats?.betaUsers ?? 0;
  const mrrCents = stats?.ledgerMrrCents ?? stats?.mrr ?? 0;

  const mix: { label: string; value: number; tone: Tone; bar: string }[] = [
    { label: t`Paying subscribers`, value: paying, tone: 'green', bar: 'bg-emerald-500' },
    { label: t`On trial`, value: trials, tone: 'blue', bar: 'bg-sky-500' },
    { label: t`Free access`, value: beta, tone: 'indigo', bar: 'bg-indigo-500' },
    { label: t`Founding members`, value: founding, tone: 'amber', bar: 'bg-amber-500' },
    {
      label: t`Inactive`,
      value: Math.max(0, total - active),
      tone: 'neutral',
      bar: 'bg-muted-foreground/40',
    },
  ];

  return (
    <AdminPage
      title={<Trans>Admin</Trans>}
      description={<Trans>Budgero Cloud at a glance: people, money and engagement</Trans>}
      actions={
        <Button onClick={() => void loadStats()} disabled={refreshing} size="sm" variant="outline">
          <RefreshCw className={cn('mr-2 h-4 w-4', refreshing && 'animate-spin')} />
          <Trans>Refresh</Trans>
        </Button>
      }
    >
      {/* Overview */}
      <div
        className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5"
        data-testid="admin-kpis"
      >
        <KpiTile
          icon={Users}
          label={t`Users`}
          value={total.toLocaleString(locale)}
          note={t`${active.toLocaleString(locale)} active`}
        />
        <KpiTile icon={Clock} label={t`On trial`} value={trials.toLocaleString(locale)} />
        <KpiTile
          icon={CreditCard}
          label={t`Paying subscribers`}
          value={paying.toLocaleString(locale)}
          note={t`renewing`}
        />
        <KpiTile
          icon={DollarSign}
          label={t`MRR`}
          value={formatUsd(mrrCents, locale, 2)}
          note={t`all providers`}
        />
        <KpiTile
          icon={Gift}
          label={t`Special access`}
          value={(founding + beta).toLocaleString(locale)}
          note={t`${founding} founding, ${beta} free`}
        />
      </div>

      {/* Activity and user mix */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <RecentActivityCard items={stats?.recentActivity ?? []} className="lg:col-span-2" />
        <AdminCard
          icon={PieChart}
          tone="green"
          title={<Trans>User mix</Trans>}
          description={<Trans>Who has which kind of access</Trans>}
        >
          <ul className="space-y-3" data-testid="user-mix">
            {mix.map((m) => (
              <li key={m.label} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span>{m.label}</span>
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums',
                      TONE_CLASS[m.tone]
                    )}
                  >
                    {m.value.toLocaleString(locale)}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className={cn('h-full rounded-full', m.bar)}
                    style={{ width: `${total > 0 ? Math.min(100, (m.value / total) * 100) : 0}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </AdminCard>
      </div>

      {/* Revenue, MRR, subscriptions, churn and trial-to-paid. */}
      <RevenueSection />

      {/* Signups per day / week / month over a date range. */}
      <SignupsSection />

      {/* Stickiness & retention — DAU/MAU + signup-cohort retention. */}
      <StickinessAnalyticsSection />

      {/* Weekly active self-host installs (SaaS admin only). */}
      <SelfHostInstallsSection />

      {/* Tools */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
        <AdminCard
          icon={Users}
          tone="blue"
          title={<Trans>Sync Clerk users</Trans>}
          description={
            <Trans>Create or migrate Budgero users from the latest Clerk directory.</Trans>
          }
          contentClassName="space-y-3"
        >
          {clerkSyncResult && (
            <div className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
              <Trans>
                Synced {clerkSyncResult.Synced ?? 0} | Created {clerkSyncResult.Created ?? 0} |
                Migrated {clerkSyncResult.Migrated ?? 0} | Updated {clerkSyncResult.Updated ?? 0}
              </Trans>
            </div>
          )}
          <Button size="sm" onClick={handleSyncClerkUsers} disabled={syncingClerk}>
            <RefreshCw className={cn('mr-2 h-4 w-4', syncingClerk && 'animate-spin')} />
            {syncingClerk ? t`Syncing...` : t`Sync Clerk Users`}
          </Button>
        </AdminCard>

        <AdminCard
          icon={MailQuestion}
          tone="violet"
          title={<Trans>Quarterly Feedback Email</Trans>}
          description={
            <Trans>
              Ask everyone active in the last 30 days what's working and what isn't. Replies go to
              hello@.
            </Trans>
          }
          contentClassName="space-y-3"
        >
          {feedbackStatus && (
            <div className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
              <Trans>
                {feedbackStatus.quarter} | Eligible {feedbackStatus.eligible} | Already sent{' '}
                {feedbackStatus.alreadySent}
                {feedbackStatus.dryRun ? t` | DRY RUN` : ''}
              </Trans>
            </div>
          )}
          {feedbackResult && (
            <div className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
              <Trans>
                Last run: sent {feedbackResult.sent ?? 0} | failed {feedbackResult.failed ?? 0}
              </Trans>
            </div>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={handleSendFeedbackBroadcast}
            disabled={sendingFeedback || !feedbackStatus || feedbackStatus.eligible === 0}
          >
            <Send className={cn('mr-2 h-4 w-4', sendingFeedback && 'animate-pulse')} />
            {sendingFeedback
              ? t`Sending...`
              : feedbackStatus && feedbackStatus.eligible === 0
                ? t`All caught up`
                : t`Send Feedback Email`}
          </Button>
        </AdminCard>

        <AdminCard
          icon={Wrench}
          title={<Trans>Shortcuts</Trans>}
          description={<Trans>Common administrative tasks</Trans>}
          contentClassName="grid gap-2"
        >
          <Button size="sm" variant="outline" className="justify-between" asChild>
            <Link to="/admin/users">
              <span className="inline-flex items-center">
                <Users className="mr-2 h-4 w-4" />
                <Trans>Manage users</Trans>
              </span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
          <Button size="sm" variant="outline" className="justify-between" asChild>
            <Link to="/admin/database">
              <span className="inline-flex items-center">
                <Database className="mr-2 h-4 w-4" />
                <Trans>Query the database</Trans>
              </span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
        </AdminCard>
      </div>

      {/* New version email: changelog of a release to every opted-in user. */}
      <ReleaseEmailSection />
    </AdminPage>
  );
}
