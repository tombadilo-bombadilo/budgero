export interface AdminStats {
  totalUsers: number;
  activeUsers: number;
  trialUsers: number;
  paidUsers: number;
  betaUsers: number;
  foundingMembers: number;
  totalRevenue: number;
  mrr: number;
  /** From the billing ledger (every provider); absent until it has data. */
  ledgerMrrCents?: number;
  activeSubscriptions?: number;
  recentActivity: AdminActivityItem[];
}

export type AdminActivityType = 'signup' | 'subscription' | 'payment' | 'refund' | 'cancellation';

/** One account-level event in the admin's recent activity feed. */
export interface AdminActivityItem {
  id: string;
  type: AdminActivityType;
  userId?: string;
  user: string;
  email?: string;
  timestamp: string;
  provider?: string;
  interval?: string;
  amountCents?: number;
  currency?: string;
}

export interface ClerkSyncResult {
  Synced: number;
  Created: number;
  Migrated: number;
  Updated: number;
}

export interface FeedbackBroadcastStatus {
  quarter: string;
  eligible: number;
  alreadySent: number;
  dryRun: boolean;
}

export interface FeedbackBroadcastResult {
  quarter: string;
  eligible: number;
  sent: number;
  failed: number;
  dryRun: boolean;
}

/** Progress of a release email broadcast (runs in the background). */
export interface ReleaseBroadcastRun {
  version: string;
  running: boolean;
  eligible: number;
  sent: number;
  skipped: number;
  failed: number;
  dryRun: boolean;
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface ReleaseBroadcastStatus {
  version: string;
  /** Every version in the server's embedded changelog, newest first. */
  versions: string[];
  /** Default subject for this version. */
  subject: string;
  eligible: number;
  alreadySent: number;
  optedOut: number;
  dryRun: boolean;
  run?: ReleaseBroadcastRun;
}

export interface ReleaseBroadcastPreview {
  version: string;
  subject: string;
  html: string;
}

export interface ReleaseBroadcastTestResult {
  to: string;
  subject: string;
  messageId: string;
  dryRun: boolean;
}

export type AnalyticsGranularity = 'daily' | 'weekly' | 'monthly';

export interface TimeSeriesPoint {
  period: string;
  count: number;
}

export interface StickinessSeriesPoint {
  day: string;
  dau: number;
  mau: number;
  /** DAU/MAU; 0 when MAU is 0. */
  stickiness: number;
}

export interface CohortRetentionCell {
  cohort: string;
  day_n: number;
  active: number;
  cohort_size: number;
  /** active / cohort_size in [0, 1]. */
  retention: number;
}

export interface CohortMeta {
  cohort: string;
  size: number;
}

export interface CohortRetentionMatrix {
  cells: CohortRetentionCell[];
  cohorts: CohortMeta[];
  max_day_n: number;
}

export interface StickinessAnalytics {
  from: string;
  to: string;
  cohort_granularity: AnalyticsGranularity;
  current: StickinessSeriesPoint;
  series: StickinessSeriesPoint[];
  cohorts: CohortRetentionMatrix;
}

/** Weekly active self-host installs: distinct update-check senders per UTC week. */
export interface SelfHostInstallWeek {
  /** Monday of the UTC week, YYYY-MM-DD. */
  week: string;
  installs: number;
  /** The current, still-open week. */
  partial: boolean;
}

export interface SelfHostVersionPing {
  version: string;
  pings: number;
  days: number;
}

export interface SelfHostInstallSummary {
  weeks: SelfHostInstallWeek[];
  versions: SelfHostVersionPing[];
  /** Window, in days, that `versions` covers. */
  days: number;
}

/** Signups per day, week or month over an inclusive UTC date range. */
export interface SignupSeriesPoint {
  /** SQLite strftime label (e.g. 2026-10-29, 2026-W43, 2026-10). */
  period: string;
  /** First day of the bucket inside the range, YYYY-MM-DD. */
  start: string;
  signups: number;
}

export interface SignupSeries {
  from: string;
  to: string;
  granularity: AnalyticsGranularity;
  total: number;
  points: SignupSeriesPoint[];
}

/** Revenue page granularity (bucket size). */
export type RevenueGranularity = 'day' | 'week' | 'month';

export interface RevenueKPIs {
  mrr_cents: number;
  prev_mrr_cents: number | null;
  active_subs: number;
  prev_active_subs: number | null;
  net_cents: number;
  prev_net_cents: number | null;
  signups: number;
  paid: number;
  trial_to_paid_pct: number | null;
  churned: number;
  churn_pct: number | null;
  prev_churn_pct: number | null;
}

/** One day, week (Monday start) or month of the revenue page. */
export interface RevenueBucket {
  start: string;
  end: string;
  gross_cents: number;
  refund_cents: number;
  net_cents: number;
  tax_cents: number;
  payments: number;
  new_subs: number;
  cancellations: number;
  churned: number;
  churn_pct: number | null;
  mrr_cents: number;
  active_yearly: number;
  active_monthly: number;
}

export interface RevenueCohort {
  start: string;
  signups: number;
  paid: number;
  paid_within_30: number;
}

export interface RevenueReport {
  from: string;
  to: string;
  granularity: RevenueGranularity;
  currency: string;
  kpis: RevenueKPIs;
  buckets: RevenueBucket[];
  cohorts: RevenueCohort[];
  sources: { provider: string; payments: number; subscriptions: number }[];
  last_sync_at?: string;
}

export interface RevenueSyncResult {
  providers: { provider: string; payments: number; subscriptions: number; error?: string }[];
}
