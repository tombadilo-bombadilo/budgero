import { isServerKnownUnreachable } from '@shared/runtime/server-reachability';
import type {
  BudgetSpaceSummary,
  BudgetSpaceMember,
  BudgetSpaceInvite,
  SettlementApprovalDto,
  SpaceInviteInspection,
} from '@shared/model/budget-spaces';
import {
  SNAPSHOT_DATA_FORMAT_VERSION,
  SYNC_PROTOCOL_VERSION,
  getClientSessionId,
} from '@budgero/runtime';
import { getGlobalToken, getLastTokenMiss, isSignedIn } from '@shared/lib/clerk-token-manager';
import { notifyUpdateRequired } from '@shared/lib/update-required';
import { IS_SELF_HOSTABLE_BUILD } from '@shared/lib/env';
import { useSelfHostAuth } from '@shared/model/useSelfHostAuth';

export class ApiError extends Error {
  /** Server-minted X-Request-Id of the failed call, for correlating error reports with server logs. */
  public requestId?: string;

  /** API route of the failed call with IDs and query removed (e.g. `/profile/onboarding`). */
  public route?: string;

  /** Whether the failed call carried an auth token. */
  public sentToken?: boolean;

  /** Why no token was available, when the call went out without one. */
  public tokenMiss?: string;

  constructor(
    message: string,
    public status: number,
    public response?: unknown,
    requestId?: string | null
  ) {
    super(message);
    this.name = 'ApiError';
    if (requestId && /^[A-Za-z0-9_-]{8,64}$/.test(requestId)) this.requestId = requestId;
  }
}

/** Wait before asking once more for a token a signed-in user should have. */
const TOKEN_RETRY_MS = 500;

/**
 * An endpoint as a route: no query, IDs replaced by `:id`. Only our own path
 * segments remain, so it can go into error reports.
 */
export function apiRouteOf(endpoint: string): string {
  const path = endpoint.split(/[?#]/)[0] ?? '';
  return path
    .split('/')
    .map((segment) =>
      /^\d+$/.test(segment) ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment) ||
      /^(user|sub|ctm|txn|pri|space)_/i.test(segment) ||
      /^[A-Za-z0-9_-]{20,}$/.test(segment)
        ? ':id'
        : segment
    )
    .join('/');
}

async function resolveToken(): Promise<string | null> {
  const token = await getGlobalToken();
  if (token || IS_SELF_HOSTABLE_BUILD || !isSignedIn()) return token;
  // Signed in but no token (Clerk refreshing, slow network): one more try,
  // since a request without a token only earns a 401.
  await new Promise((resolve) => setTimeout(resolve, TOKEN_RETRY_MS));
  return getGlobalToken();
}

class ApiClient {
  private baseUrl: string;

  constructor() {
    this.baseUrl = import.meta.env.VITE_API_BASE_URL || '/api/v1';
  }

  private handleUnauthorized(status: number, endpoint: string): void {
    if (!IS_SELF_HOSTABLE_BUILD) return;
    if (status !== 401) return;
    // A 401 from the auth endpoints means bad credentials, not a stale
    // session — let the form show the error instead of reloading.
    if (endpoint.startsWith('/auth/local/')) return;
    try {
      useSelfHostAuth.getState().clearSession();
    } catch {
      /* no-op */
    }
    if (typeof window !== 'undefined') {
      window.location.href = '/';
    }
  }

  /**
   * Performs a fetch with timeout-based abort, validates the response status
   * (rethrowing ApiError on non-2xx), and normalizes network/timeout/abort
   * failures into ApiError. Callers are responsible for parsing the response
   * body. The provided `buildConfig` receives the timeout abort signal and the
   * resolved auth token so each caller can assemble its own request config.
   * `timeoutMs <= 0` disables the timeout entirely, for calls known to
   * plausibly run long (admin ad-hoc SQL, full-database downloads).
   */
  private async rawFetch(
    endpoint: string,
    timeoutMs: number,
    buildConfig: (signal: AbortSignal, token: string | null) => RequestInit
  ): Promise<Response> {
    const url = `${this.baseUrl}${endpoint}`;

    // The server did not answer the last probe: fail now, so the caller falls
    // back to the local copy at once and not after the token and request
    // timeouts (startup took a minute on a connection that carries nothing).
    if (isServerKnownUnreachable()) {
      const error = new ApiError('Network error: server unreachable', 0);
      error.route = apiRouteOf(endpoint);
      error.sentToken = false;
      throw error;
    }

    const token = await resolveToken();
    const tagged = (error: ApiError): ApiError => {
      error.route = apiRouteOf(endpoint);
      error.sentToken = Boolean(token);
      if (!token) error.tokenMiss = getLastTokenMiss() ?? undefined;
      return error;
    };

    const controller = new AbortController();
    const timeoutId =
      timeoutMs > 0
        ? setTimeout(() => {
            controller.abort();
          }, timeoutMs)
        : null;

    const config = buildConfig(controller.signal, token);
    // Per-visit id the server logs with this request (error report ↔ server log).
    const headers = new Headers(config.headers);
    headers.set('X-Client-Session', getClientSessionId());
    config.headers = headers;

    try {
      const response = await fetch(url, config);
      if (timeoutId !== null) clearTimeout(timeoutId);

      if (!response.ok) {
        if (response.status === 401) {
          this.handleUnauthorized(response.status, endpoint);
        }
        if (response.status === 426) {
          // Server refused to sync: this build doesn't understand the
          // space's data format. Surface the blocking update prompt.
          notifyUpdateRequired('server-426');
        }
        const errorText = await response.text();
        throw tagged(
          new ApiError(
            errorText || `HTTP ${response.status}`,
            response.status,
            errorText,
            response.headers.get('x-request-id')
          )
        );
      }

      return response;
    } catch (error) {
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (error instanceof ApiError) {
        if (error.status === 401) {
          this.handleUnauthorized(error.status, endpoint);
        }
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw tagged(new ApiError('Request timeout', 0, 'timeout'));
      }

      throw tagged(new ApiError(`Network error: ${error}`, 0));
    }
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
    timeoutMs = 15000
  ): Promise<T> {
    const response = await this.rawFetch(endpoint, timeoutMs, (signal, token) => ({
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }),
        ...options.headers,
      },
      signal,
      ...options,
    }));

    // Handle empty responses
    const contentType = response.headers.get('content-type');
    if (contentType && contentType.includes('application/json')) {
      return await response.json();
    }

    return {} as T;
  }

  // HTTP methods. `timeoutMs` defaults to 15s; pass 0 to disable for calls
  // known to plausibly run longer (e.g. ad-hoc admin SQL).
  async get<T>(endpoint: string, timeoutMs?: number): Promise<T> {
    return this.request<T>(endpoint, { method: 'GET' }, timeoutMs);
  }

  async post<T>(endpoint: string, data?: unknown, timeoutMs?: number): Promise<T> {
    return this.request<T>(
      endpoint,
      {
        method: 'POST',
        body: data ? JSON.stringify(data) : undefined,
      },
      timeoutMs
    );
  }

  async put<T>(endpoint: string, data?: unknown, timeoutMs?: number): Promise<T> {
    return this.request<T>(
      endpoint,
      {
        method: 'PUT',
        body: data ? JSON.stringify(data) : undefined,
      },
      timeoutMs
    );
  }

  async delete<T>(endpoint: string, timeoutMs?: number): Promise<T> {
    return this.request<T>(endpoint, { method: 'DELETE' }, timeoutMs);
  }

  async uploadBinary<T>(
    endpoint: string,
    data: Uint8Array,
    headers?: Record<string, string>,
    timeoutMs = 30000
  ): Promise<T> {
    const response = await this.rawFetch(endpoint, timeoutMs, (signal, token) => ({
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: data,
      signal,
    }));

    // Handle empty responses
    const contentType = response.headers.get('content-type');
    if (contentType && contentType.includes('application/json')) {
      return await response.json();
    }

    return {} as T;
  }

  async downloadBinary(
    endpoint: string,
    headers?: Record<string, string>,
    timeoutMs = 30000
  ): Promise<{ data: Uint8Array; headers: Headers }> {
    const response = await this.rawFetch(endpoint, timeoutMs, (signal, token) => ({
      method: 'GET',
      cache: 'no-store',
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      signal,
    }));

    const arrayBuffer = await response.arrayBuffer();
    return {
      data: new Uint8Array(arrayBuffer),
      headers: response.headers,
    };
  }
}

export const apiClient = new ApiClient();

// Authentication API (profile endpoints only - no more login/register)
export const authApi = {
  getProfile: () => apiClient.get<unknown>('/profile'),
  recordActivityHeartbeat: () => apiClient.post<void>('/profile/activity/heartbeat'),
  updateProfile: (name: string, email: string) =>
    apiClient.put<unknown>('/profile', { name, email }),
  setMasterPasswordStatus: (isSet: boolean) =>
    apiClient.put<{ success: boolean; is_master_password_set: boolean }>(
      '/profile/master-password',
      { is_set: isSet }
    ),
  resetMasterPassword: () => apiClient.post<{ success: boolean }>('/profile/master-password/reset'),
  updateOnboarding: (payload: {
    status: string;
    snoozed_until?: string | null;
    where_heard_about?: string;
  }) => apiClient.post('/profile/onboarding', payload),
};

export type PaymentProvider = 'lemonsqueezy' | 'creem' | 'googleplay';

/** Why the user cancelled, from the cancel dialog. */
export interface CancelSubscriptionBody {
  reason: string;
  /** Trimmed, at most 2,000 characters; empty when none was written. */
  note: string;
  app_version?: string;
}

export const subscriptionApi = {
  getStatus: () =>
    apiClient.get<{
      subscription_status: string;
      subscription_id?: string;
      customer_id?: string;
      variant_id?: string;
      trial_ends_at?: string;
      subscription_ends_at?: string;
      current_period_end?: string;
      payment_provider?: PaymentProvider | '';
    }>('/subscription/status'),
  getPlans: (provider?: PaymentProvider) =>
    apiClient.get<{
      plans: {
        id: string;
        name: string;
        description: string;
        price: number;
        price_formatted: string;
        interval: string;
        interval_count: number;
      }[];
      provider?: PaymentProvider;
      /** Only with DEV_TOOLS_ENABLED: providers the QA picker can switch between. */
      available_providers?: PaymentProvider[];
    }>(provider ? `/subscription/plans?provider=${provider}` : '/subscription/plans'),
  createCheckout: (variantId: string, provider?: PaymentProvider) =>
    apiClient.post<{
      provider?: PaymentProvider;
      url: string;
    }>('/subscription/checkout', {
      variant_id: variantId,
      ...(provider ? { provider } : {}),
    }),
  /** Android app: what to sell in Google Play. 404 = purchases are off. */
  getGooglePlayConfig: () =>
    apiClient.get<{ product_id: string; account_id: string }>('/subscription/googleplay'),
  /** Checks a purchase made in the Android app and activates it. */
  verifyGooglePlayPurchase: (purchaseToken: string) =>
    apiClient.post<{ status: string }>('/subscription/googleplay/verify', {
      purchase_token: purchaseToken,
    }),
  getCustomerPortal: () => apiClient.get<{ url: string }>('/subscription/portal'),
  /** The body is optional: the server stores reason and note after a successful cancel. */
  cancelSubscription: (body?: CancelSubscriptionBody) =>
    apiClient.post<{ message: string }>('/subscription/cancel', body),
  resumeSubscription: () => apiClient.post<{ message: string }>('/subscription/resume'),
  updatePlan: (variantId: string) =>
    apiClient.post<{ message: string }>('/subscription/update', { variant_id: variantId }),
  getInvoices: () =>
    apiClient.get<{
      invoices: {
        id: string;
        status: string;
        status_formatted: string;
        total: number;
        total_formatted: string;
        created_at: string;
        updated_at: string;
        refunded_at?: string;
        invoice_url: string;
      }[];
    }>('/subscription/invoices'),
  getDetails: () =>
    apiClient.get<{
      subscription: {
        id: string;
        provider?: PaymentProvider;
        status: string;
        variant_id: string;
        variant_name?: string;
        product_name?: string;
        price_cents?: number;
        price_formatted?: string;
        interval?: string;
        interval_count?: number;
        current_period_end?: string;
        trial_ends_at?: string;
        ends_at?: string;
        renews_at?: string;
        card_brand?: string;
        card_last_four?: string;
        customer_portal_url?: string;
        update_payment_method_url?: string;
        latest_invoice?: {
          id: string;
          subscription_id?: number;
          billing_reason?: string;
          status: string;
          status_formatted?: string;
          card_brand?: string;
          card_last_four?: string;
          currency?: string;
          currency_rate?: string;
          subtotal?: number;
          subtotal_formatted?: string;
          discount_total?: number;
          discount_total_formatted?: string;
          tax?: number;
          tax_formatted?: string;
          total: number;
          total_formatted: string;
          invoice_url?: string;
          created_at?: string;
          updated_at?: string;
          refunded?: boolean;
          refunded_at?: string;
          test_mode?: boolean;
        } | null;
        upcoming_invoice?: {
          id: string;
          subscription_id?: number;
          billing_reason?: string;
          status: string;
          status_formatted?: string;
          card_brand?: string;
          card_last_four?: string;
          currency?: string;
          currency_rate?: string;
          subtotal?: number;
          subtotal_formatted?: string;
          discount_total?: number;
          discount_total_formatted?: string;
          tax?: number;
          tax_formatted?: string;
          total: number;
          total_formatted: string;
          invoice_url?: string;
          created_at?: string;
          updated_at?: string;
          refunded?: boolean;
          refunded_at?: string;
          test_mode?: boolean;
        } | null;
      } | null;
    }>('/subscription/details'),
};

export interface DatabaseState {
  version: number;
  hash?: string;
  space_id?: string;
  /** Latest version in the server's mutation log. */
  mutation_version?: number;
  /** Log position the stored snapshot covers (0 = unknown, legacy upload). */
  snapshot_mutation_version?: number;
  snapshot_data_format_version?: number;
  snapshot_size_bytes?: number;
  snapshot_updated_at?: string;
  /** Snapshot version of the latest restore or import (0 = none). */
  out_of_band_version?: number;
}

export interface MutationLogEntry {
  id: string;
  user_id: string;
  version: number;
  base_version: number;
  timestamp: string;
  encrypted_payload?: string;
}

export interface MutationLogPage {
  space_id: string;
  latest_version: number;
  entries: MutationLogEntry[];
}

export const syncApi = {
  getMutationLog: (spaceId: string, options: { before?: number; limit?: number } = {}) => {
    const params = new URLSearchParams({ space_id: spaceId });
    if (options.before) params.set('before', String(options.before));
    if (options.limit) params.set('limit', String(options.limit));
    return apiClient.get<MutationLogPage>(`/sync/mutations?${params.toString()}`);
  },
};

/** One stored earlier copy of a workspace snapshot (server keeps the last few). */
export interface SnapshotHistoryEntry {
  id: number;
  sync_version: number;
  mutation_version: number;
  size_bytes: number;
  became_current_at: string;
  replaced_at: string;
  origin: 'sync' | 'out_of_band' | 'restore';
  encryption_key_version: number;
  restorable: boolean;
  /** False for copies older than the latest "go back": only going back is possible. */
  replayable?: boolean;
}

export interface SnapshotHistory {
  current: {
    sync_version: number;
    mutation_version: number;
    size_bytes: number;
    updated_at: string;
    encryption_key_version: number;
    origin: 'sync' | 'out_of_band' | 'restore';
  } | null;
  entries: SnapshotHistoryEntry[];
}

/**
 * Snapshot uploads and downloads can be several megabytes on a slow link, so
 * they get longer than the 30 s default (the server allows them 10 minutes).
 * An upload's limit grows with its size, assuming at least 32 KB/s.
 */
export const SNAPSHOT_DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const SNAPSHOT_UPLOAD_MIN_TIMEOUT_MS = 60 * 1000;
const SNAPSHOT_UPLOAD_MAX_TIMEOUT_MS = 10 * 60 * 1000;
const SLOWEST_UPLOAD_BYTES_PER_SECOND = 32 * 1024;

export function snapshotUploadTimeoutMs(bytes: number): number {
  const needed = SNAPSHOT_UPLOAD_MIN_TIMEOUT_MS + (bytes / SLOWEST_UPLOAD_BYTES_PER_SECOND) * 1000;
  return Math.min(SNAPSHOT_UPLOAD_MAX_TIMEOUT_MS, Math.round(needed));
}

export const blobApi = {
  /** Earlier copies of this workspace's snapshot kept by the server. */
  listHistory: (spaceId: string): Promise<SnapshotHistory> =>
    apiClient.get<SnapshotHistory>(
      `/database/blob/history?space_id=${encodeURIComponent(spaceId)}`
    ),

  /** The encrypted bytes of one earlier copy (decrypted on the device only). */
  downloadHistory: (spaceId: string, entryId: number) =>
    apiClient.downloadBinary(
      `/database/blob/history/${entryId}?space_id=${encodeURIComponent(spaceId)}`,
      { 'X-Budgero-Protocol': String(SYNC_PROTOCOL_VERSION) },
      SNAPSHOT_DOWNLOAD_TIMEOUT_MS
    ),

  /** Make an earlier copy the workspace's snapshot again (every device reloads it). */
  /**
   * mode 'replay' re-applies every change made after the copy; 'reset' goes
   * back to exactly that copy and discards them.
   */
  restoreHistory: (
    spaceId: string,
    entryId: number,
    mode: 'replay' | 'reset' = 'replay'
  ): Promise<{ version: number; mutation_version: number }> =>
    apiClient.post(
      `/database/blob/history/${entryId}/restore?space_id=${encodeURIComponent(spaceId)}&mode=${mode}`,
      {}
    ),

  // Get lightweight sync state (version/hash) for a space
  getState: async (spaceId: string): Promise<DatabaseState | null> => {
    try {
      return await apiClient.get<DatabaseState>(
        `/database/state?space_id=${encodeURIComponent(spaceId)}`
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  },

  downloadBlob: async (spaceId: string): Promise<{ data: Uint8Array; headers: Headers } | null> => {
    try {
      return await apiClient.downloadBinary(
        `/database/blob?space_id=${encodeURIComponent(spaceId)}`,
        { 'X-Budgero-Protocol': String(SYNC_PROTOCOL_VERSION) },
        SNAPSHOT_DOWNLOAD_TIMEOUT_MS
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        // No blob exists yet - this is fine for new users
        return null;
      }
      throw error;
    }
  },

  uploadBlob: (
    spaceId: string,
    data: Uint8Array,
    version?: number,
    keyVersion?: number,
    mutationVersion?: number,
    outOfBand?: boolean
  ) => {
    const headers: Record<string, string> = {
      // Declares both what we write and what we understand; the server
      // gates stale clients off newer-format spaces with 426 responses.
      // Snapshots stay format 2 (mutation format 3 only added op codes), so
      // older builds can still restore them.
      'X-Data-Format-Version': String(SNAPSHOT_DATA_FORMAT_VERSION),
      'X-Budgero-Protocol': String(SYNC_PROTOCOL_VERSION),
    };
    if (version !== undefined) {
      headers['X-Database-Version'] = version.toString();
    }
    if (keyVersion !== undefined) {
      headers['X-Encryption-Key-Version'] = keyVersion.toString();
    }
    if (mutationVersion !== undefined) {
      // Binds the blob to its mutation-log position: fresh devices restore
      // the blob and replay the log from exactly here.
      headers['X-Mutation-Version'] = mutationVersion.toString();
    }
    if (outOfBand) {
      // Content not covered by the mutation log (import/restore): the server
      // relays this to other connected clients so they download the blob.
      headers['X-Out-Of-Band'] = '1';
      // Apps up to 1.30.1 skipped to the end of the log after such an upload;
      // the server holds those back when they are behind, but not this one.
      headers['X-Keeps-Log-Position'] = '1';
    }
    return apiClient.uploadBinary<{ version: number; hash: string }>(
      `/database/blob?space_id=${encodeURIComponent(spaceId)}`,
      data,
      headers,
      snapshotUploadTimeoutMs(data.byteLength)
    );
  },
};

export const spaceApi = {
  listSpaces: () => apiClient.get<BudgetSpaceSummary[]>('/budget-spaces'),
  createSpace: (displayName: string) =>
    apiClient.post<BudgetSpaceSummary>('/budget-spaces', { display_name: displayName }),
  deleteSpace: (spaceId: string) =>
    apiClient.delete<{ success: boolean }>(`/budget-spaces/${spaceId}`),
  updateSpace: (spaceId: string, payload: { display_name?: string }) =>
    apiClient.put(`/budget-spaces/${spaceId}`, payload),
  listMembers: (spaceId: string) =>
    apiClient.get<BudgetSpaceMember[]>(`/budget-spaces/${spaceId}/members`),
  listSettlementApprovals: (spaceId: string) =>
    apiClient.get<SettlementApprovalDto[]>(`/budget-spaces/${spaceId}/settlement-approvals`),
  approveSettlement: (spaceId: string, fingerprint: string) =>
    apiClient.post<SettlementApprovalDto>(`/budget-spaces/${spaceId}/settlement-approvals`, {
      fingerprint,
    }),
  revokeSettlementApproval: (spaceId: string, fingerprint: string) =>
    apiClient.delete(`/budget-spaces/${spaceId}/settlement-approvals/${fingerprint}`),
  removeMember: (spaceId: string, memberId: string) =>
    apiClient.delete(`/budget-spaces/${spaceId}/members/${memberId}`),
  listInvites: (spaceId: string) =>
    apiClient.get<BudgetSpaceInvite[]>(`/budget-spaces/${spaceId}/invites`),
  createInvite: (spaceId: string, email: string, inviteSecretHash: string, expiresAt?: string) =>
    apiClient.post<BudgetSpaceInvite>(`/budget-spaces/${spaceId}/invites`, {
      email,
      invite_secret: inviteSecretHash,
      expires_at: expiresAt,
    }),
  cancelInvite: (spaceId: string, inviteId: string) =>
    apiClient.delete(`/budget-spaces/${spaceId}/invites/${inviteId}`),
  attachInviteBundle: (spaceId: string, inviteId: string, encryptedBundle: string) =>
    apiClient.put(`/budget-spaces/${spaceId}/invites/${inviteId}/bundle`, {
      encrypted_bundle: encryptedBundle,
    }),
  updateEncryptedKey: (spaceId: string, encryptedSpaceKey: string) =>
    apiClient.put(`/budget-spaces/${spaceId}/members/me/encrypted-key`, {
      encrypted_space_key: encryptedSpaceKey,
    }),
  updateEncryptedKeys: (encryptedSpaceKeys: Record<string, string>) =>
    apiClient.put('/budget-spaces/members/me/encrypted-keys', {
      encrypted_space_keys: encryptedSpaceKeys,
    }),
  // NOTE: incrementEncryptionKeyVersion moved to WebSocket for proper sender exclusion
  inspectInvite: (inviteSecret: string) =>
    apiClient.post<SpaceInviteInspection>(`/budget-space-invites/inspect`, {
      invite_secret: inviteSecret,
    }),
  redeemInvite: (inviteSecret: string, encryptedSpaceKey: string) =>
    apiClient.post<BudgetSpaceSummary>(`/budget-space-invites/redeem`, {
      invite_secret: inviteSecret,
      encrypted_space_key: encryptedSpaceKey,
    }),
};

export interface LatestVersionInfo {
  latest_version: string;
  build_version: string;
}

// Version metadata (public). On self-host, the server answers from its cached
// daily lookup against the Budgero cloud endpoint — this call never triggers
// a network fetch per request.
export const versionApi = {
  getLatest: () => apiClient.get<LatestVersionInfo>('/version/latest'),
};

export const offlineApi = {
  getPubKey: () =>
    apiClient.get<{ kty: string; crv: string; alg: string; x: string; y: string }>(
      '/offline/pubkey'
    ),
  issueEntitlement: () => apiClient.post<{ token: string }>('/offline/entitlement'),
};

export interface PushTokenResponse {
  token: string;
  space_id: string;
  created_at: string;
  is_enabled: boolean;
}

export interface PushTokenStatus {
  has_token: boolean;
  space_id?: string;
  created_at?: string;
  last_used?: string;
  is_enabled: boolean;
}

export interface PushQueueItem {
  id: string;
  user_id: string;
  space_id: string;
  /** Client-generated dedup id from the original POST /push (omitted when the
   *  sender did not provide one). Doubles as the stable external reference for
   *  transactions.updateByRef / deleteByRef. */
  message_id?: string;
  encrypted_payload: string;
  status: 'pending' | 'processed' | 'failed';
  created_at: string;
  processed_at?: string;
}

export interface PushQueueResponse {
  items: PushQueueItem[];
  count: number;
}

export interface PushQueueStats {
  pending: number;
  processed: number;
  failed: number;
  total: number;
}

export interface PushEncryptionInfo {
  space_id: string;
  has_token: boolean;
  info: {
    algorithm: string;
    key_derivation: string;
    payload_format: string;
    encoding: string;
    supported_opcodes: string;
  };
}

export const pushApi = {
  generateToken: () => apiClient.post<PushTokenResponse>('/push/token'),

  getTokenStatus: () => apiClient.get<PushTokenStatus>('/push/token'),

  toggleToken: (enabled: boolean) =>
    apiClient.put<{ enabled: boolean }>('/push/token', { enabled }),

  revokeToken: () => apiClient.delete<{ status: string }>('/push/token'),

  // Get pending items from the push queue
  getQueue: (spaceId?: string) => {
    const query = spaceId ? `?space_id=${encodeURIComponent(spaceId)}` : '';
    return apiClient.get<PushQueueResponse>(`/push/queue${query}`);
  },

  ackQueueItem: (id: string, status: 'processed' | 'failed' = 'processed') =>
    apiClient.put<{ id: string; status: string }>(`/push/queue/${id}`, { status }),

  getStats: () => apiClient.get<PushQueueStats>('/push/stats'),

  clearQueue: (opts?: { all?: boolean }) => {
    const qs = opts?.all ? '?all=1' : '';
    return apiClient.delete<{ status: string; deleted: number }>(`/push/queue${qs}`);
  },

  // Get encryption info for setting up external clients
  getEncryptionInfo: () => apiClient.get<PushEncryptionInfo>('/push/info'),
};

export type AccessKeyRights = 'read' | 'write';

export interface AccessKey {
  id: string;
  name: string;
  spaceId: string;
  rights: AccessKeyRights;
  allowDestructive: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreateAccessKeyRequest {
  spaceId: string;
  name: string;
  rights: AccessKeyRights;
  allowDestructive: boolean;
}

// Access keys for the CLI / MCP (one user, one space). Management routes only
// work with a normal login, never with an access key.
export const accessKeysApi = {
  list: () => apiClient.get<{ accessKeys: AccessKey[] }>('/access-keys'),
  create: (request: CreateAccessKeyRequest) =>
    apiClient.post<{ key: string; accessKey: AccessKey }>('/access-keys', request),
  revoke: (id: string) => apiClient.delete<void>(`/access-keys/${encodeURIComponent(id)}`),
  createPairing: (request: { lookupId: string; ciphertext: string; accessKeyId: string }) =>
    apiClient.post<{ expiresAt: string }>('/access-keys/pairings', request),
};
