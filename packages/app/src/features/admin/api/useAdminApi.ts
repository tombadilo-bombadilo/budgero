import { useMemo } from 'react';
import { useApiClient } from '@shared/hooks/useApiClient';
import { buildDatabaseTableUrl } from '@features/admin/api/database-table-url';
import type {
  DatabaseTableSummary,
  DatabaseTableDataResponse,
  DatabaseTableQueryOptions,
  UpdateDatabaseRowRequest,
  UpdateDatabaseRowResponse,
  AdminQueryResult,
} from '@features/admin/model/admin-database';
import type {
  SelfHostRegistrationSettings,
  SelfHostAdminStats,
  SelfHostAdminUser,
} from '@features/admin/model/admin-self-host';
import type {
  AdminUserDetails,
  InactiveUsersResponse,
  PurgeUserResult,
} from '@features/admin/model/admin-users';
import type {
  AdminStats,
  ClerkSyncResult,
  FeedbackBroadcastResult,
  FeedbackBroadcastStatus,
  ReleaseBroadcastPreview,
  ReleaseBroadcastRun,
  ReleaseBroadcastStatus,
  ReleaseBroadcastTestResult,
  AnalyticsGranularity,
  StickinessAnalytics,
  SelfHostInstallSummary,
  SignupSeries,
  RevenueGranularity,
  RevenueReport,
  RevenueSyncResult,
} from '@features/admin/model/admin-dashboard';

// Admin ad-hoc SQL can scan large tables; give it more room than the 15s
// default rather than letting long queries abort mid-flight.
const ADMIN_QUERY_TIMEOUT_MS = 120_000;

export function useAdminApi() {
  const apiClient = useApiClient();

  return useMemo(
    () => ({
      getStats: () => apiClient.get<AdminStats>('/admin/stats'),

      getUsers: () => apiClient.get('/admin/users'),
      getUser: (userId: string) => apiClient.get(`/admin/users/${userId}`),
      getUserDetails: (userId: string, windowDays = 365) =>
        apiClient.get<AdminUserDetails>(`/admin/users/${userId}/details?windowDays=${windowDays}`),
      grantFoundingMember: (userId: string) =>
        apiClient.post(`/admin/users/${userId}/founding-member`),
      grantBetaAccess: (userId: string, days: number) =>
        apiClient.post(`/admin/users/${userId}/beta-access`, { days }),
      revokeAccess: (userId: string) => apiClient.post(`/admin/users/${userId}/revoke-access`),
      makeAdmin: (userId: string) => apiClient.post(`/admin/users/${userId}/make-admin`),
      resetUserData: (userId: string) => apiClient.post(`/admin/users/${userId}/reset-data`),
      blockUser: (userId: string) => apiClient.post(`/admin/users/${userId}/block`),
      unblockUser: (userId: string) => apiClient.post(`/admin/users/${userId}/unblock`),
      getInactiveUsers: (days: number) =>
        apiClient.get<InactiveUsersResponse>(`/admin/users/inactive?days=${days}`),
      purgeUsers: (userIds: string[], deleteFromClerk: boolean) =>
        apiClient.post<{ results: PurgeUserResult[] }>(
          '/admin/users/purge',
          { user_ids: userIds, delete_from_clerk: deleteFromClerk, confirm: 'DELETE' },
          120_000
        ),

      getSelfHostRegistration: () =>
        apiClient.get<SelfHostRegistrationSettings>('/admin/selfhost/registration'),
      updateSelfHostRegistration: (registrationEnabled: boolean) =>
        apiClient.put<SelfHostRegistrationSettings>('/admin/selfhost/registration', {
          registrationEnabled,
        }),
      getSelfHostStats: () => apiClient.get<SelfHostAdminStats>('/admin/selfhost/stats'),
      getSelfHostUsers: () => apiClient.get<SelfHostAdminUser[]>('/admin/selfhost/users'),
      createSelfHostUser: (email: string, name: string, password: string, isAdmin: boolean) =>
        apiClient.post('/admin/selfhost/users', { email, name, password, isAdmin }),
      resetSelfHostPassword: (userId: string, password: string) =>
        apiClient.post(`/admin/selfhost/users/${userId}/reset-password`, { password }),
      deleteSelfHostUser: (userId: string) => apiClient.delete(`/admin/selfhost/users/${userId}`),
      // Full-database download has no natural upper bound — disable the timeout.
      downloadSelfHostDatabase: () =>
        apiClient.downloadBinary('/admin/selfhost/database/download', undefined, 0),

      syncClerkUsers: () => apiClient.post<ClerkSyncResult>('/admin/sync/clerk'),
      syncLemonSqueezy: () => apiClient.post('/admin/sync/lemonsqueezy'),

      // Quarterly feedback broadcast (SaaS only). Sending walks all eligible
      // recipients sequentially with pacing, so give it the long timeout.
      getFeedbackBroadcastStatus: () =>
        apiClient.get<FeedbackBroadcastStatus>('/admin/broadcast/feedback'),
      sendFeedbackBroadcast: () =>
        apiClient.post<FeedbackBroadcastResult>(
          '/admin/broadcast/feedback',
          undefined,
          ADMIN_QUERY_TIMEOUT_MS
        ),

      // New version email (SaaS only). Content comes from the changelog the
      // server embeds; the send runs in the background, so poll the status.
      getReleaseBroadcastStatus: (version?: string) =>
        apiClient.get<ReleaseBroadcastStatus>(
          `/admin/broadcast/release${version ? `?version=${encodeURIComponent(version)}` : ''}`
        ),
      getReleaseBroadcastPreview: (version: string, subject?: string) => {
        const params = new URLSearchParams({ version });
        if (subject) params.set('subject', subject);
        return apiClient.get<ReleaseBroadcastPreview>(
          `/admin/broadcast/release/preview?${params.toString()}`
        );
      },
      sendReleaseBroadcastTest: (version: string, subject?: string) =>
        apiClient.post<ReleaseBroadcastTestResult>('/admin/broadcast/release/test', {
          version,
          subject,
        }),
      startReleaseBroadcast: (version: string, subject?: string) =>
        apiClient.post<ReleaseBroadcastRun>('/admin/broadcast/release', { version, subject }),

      // Stickiness analytics: DAU/MAU + signup-cohort retention (SaaS only)
      getStickinessAnalytics: (
        from: string,
        to: string,
        cohort: AnalyticsGranularity,
        maxDayN: number
      ) => {
        const params = new URLSearchParams({
          from,
          to,
          cohort,
          max_day_n: String(maxDayN),
        });
        return apiClient.get<StickinessAnalytics>(`/admin/stickiness?${params.toString()}`);
      },

      // Signups per day/week/month over a date range (SaaS only)
      getSignups: (from: string, to: string, granularity: AnalyticsGranularity) => {
        const params = new URLSearchParams({ from, to, granularity });
        return apiClient.get<SignupSeries>(`/admin/signups?${params.toString()}`);
      },

      // Revenue page: payments, MRR, subscriptions, churn, trial→paid (SaaS only)
      getRevenue: (from: string, to: string, granularity: RevenueGranularity) => {
        const params = new URLSearchParams({ from, to, granularity });
        return apiClient.get<RevenueReport>(`/admin/revenue?${params.toString()}`);
      },
      syncRevenue: () => apiClient.post<RevenueSyncResult>('/admin/revenue/sync'),

      // Weekly active self-host installs from the update check (SaaS only)
      getSelfHostInstalls: () => apiClient.get<SelfHostInstallSummary>('/admin/selfhost-installs'),

      getDatabaseTables: () => apiClient.get<DatabaseTableSummary[]>('/admin/database/tables'),
      getSavedQueries: () =>
        apiClient.get<
          { id: number; name: string; query: string; createdAt: string; updatedAt: string }[]
        >('/admin/database/queries'),
      saveQuery: (name: string, query: string) =>
        apiClient.post<{ success: boolean; id?: number; name: string }>('/admin/database/queries', {
          name,
          query,
        }),
      deleteSavedQuery: (name: string) =>
        apiClient.delete(`/admin/database/queries/${encodeURIComponent(name)}`),
      getDatabaseTableData: (tableName: string, options: DatabaseTableQueryOptions = {}) =>
        apiClient.get<DatabaseTableDataResponse>(buildDatabaseTableUrl(tableName, options)),
      updateDatabaseRow: (tableName: string, payload: UpdateDatabaseRowRequest) =>
        apiClient.put<UpdateDatabaseRowResponse>(
          `/admin/database/tables/${encodeURIComponent(tableName)}/row`,
          payload
        ),
      runDatabaseQuery: (query: string) =>
        apiClient.post<AdminQueryResult>(
          '/admin/database/query',
          { query },
          ADMIN_QUERY_TIMEOUT_MS
        ),
    }),
    [apiClient]
  );
}
