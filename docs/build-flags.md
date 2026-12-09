# Budgero Build & Runtime Flags

This reference tracks the feature flags and environment toggles that change how Budgero is built or behaves at runtime. Values prefixed with `VITE_` are baked into the frontend bundle at build time, while the Go backend and helper CLIs read from standard environment variables.

---

## Frontend (Vite) flags

### `VITE_SELF_HOSTABLE`
- **Set by**: `scripts/dev-selfhost.mjs`, CI when building the standalone binary.
- **Consumed via**: `IS_SELF_HOSTABLE_BUILD` (`packages/app/src/shared/lib/env.ts`).
- **Key usages**:
  - Auth flow uses self-host auth instead of Clerk (`packages/app/src/app/AdminAuthGuard.tsx`, `packages/app/src/app/router.tsx`).
  - Navigation hides SaaS-only routes (account/subscription) (`packages/app/src/app/layout/desktop-shell/DesktopShell.tsx`, `packages/app/src/widgets/navigation/MobileBottomNav.tsx`).
  - Connectivity probes skip Clerk token checks (`packages/app/src/shared/runtime/connectivity-service.ts`).
  - Workspace gate and settings unlock all features without subscription prompts (`packages/app/src/pages/settings/WorkspaceSettingsPage.tsx`).
  - OPFS filenames receive a `_self_host` suffix and server snapshots are always attempted before falling back to cached data (`packages/app/src/shared/runtime/app-runtime.ts`).
- **Purpose**: Removes SaaS-specific UX (subscriptions, Clerk auth) so the same frontend can be bundled with the self-host API.

### `VITE_API_BASE_URL`
- **Set by**: `.env.local`, deployment configs.
- **Key usages**: HTTP clients and health checks target this base (`packages/app/src/shared/api/api-client.ts`, `packages/app/src/shared/hooks/useApiClient.ts`, `packages/app/src/shared/api/health.ts`).
- **Purpose**: Points the SPA at the desired Budgero API (local dev, staging, production, etc.).

### `VITE_CLERK_PUBLISHABLE_KEY`
- **Key usage**: Injected into ClerkProvider inside `packages/app/src/main.tsx`.
- **Purpose**: Enables Clerk authentication for SaaS builds; absent for self-host/core flavors.

### `VITE_E2E_SKIP_SERVER`
- **Set by**: Playwright fixtures or localStorage key `budgero_e2e_skip_server`.
- **Key usages**:
  - `AppRuntime` can skip snapshot downloads to keep tests deterministic (`packages/app/src/shared/runtime/app-runtime.ts`).
  - Snapshot uploads are suppressed when also paired with `VITE_E2E_DISABLE_UPLOAD`.
- **Purpose**: Makes browser E2E tests run without depending on live API responses.

### `VITE_E2E_DISABLE_UPLOAD`
- **Key usage**: Stops snapshot-store from writing blobs back to the server during tests (`packages/app/src/shared/runtime/`).
- **Purpose**: Keeps shared QA tenants clean.

### Other Vite flags
- `VITE_API_URL` / `VITE_APP_ENV` / `VITE_WEBAUTHN_API_BASE_URL`: documented in `packages/app/README.md` for completeness, but the SPA currently relies on `VITE_API_BASE_URL`. Keep them in sync if you introduce alternative tooling.

---

## Backend & CLI flags

### `SELF_HOSTABLE`
- **Set by**:
  - `scripts/dev-selfhost.mjs` before spawning the Go server.
  - `packages/server/cmd/shared/server.go:29` forces it to `"true"` when the `budgero` binary is used.
- **Key usages**:
  - Hides SaaS settings in admin handlers and auth middleware (`packages/server/internal/adapter/driving/http/handler/admin.go`).
  - Enables local JWT issuance (`packages/server/internal/adapter/driving/http/middleware/selfhost_jwt.go`).
  - Frontend expects this flag to be mirrored as `VITE_SELF_HOSTABLE`.
  - Points the SQLite database at `data/budgero_self_host.db` unless `DB_PATH` overrides the location.
- **Purpose**: Enables all self-host overrides on the API tier (no Lemon Squeezy, no Clerk validation, local JWT tokens, etc.).

### `SELF_HOST_JWT_SECRET` / `SELF_HOST_JWT_TTL_HOURS`
- **Key usages**: `packages/server/internal/adapter/driving/http/middleware/selfhost_jwt.go` reads/generates the signing secret and TTL for locally issued tokens. When unset, the CLI now generates a random value and exports it to the process env.
- **Purpose**: Required for self-host auth to exchange passwords for JWTs without Clerk.

### `CSP_CONNECT_SRC` / `CSP_CONNECT_STRICT` / `CSP_CLERK_FRONTEND_API`
- **Key usage**: `packages/server/internal/adapter/driving/http/middleware/security.go` (`BuildCSP`) builds the Content-Security-Policy per edition: self-host (`SELF_HOSTABLE`) allows no third-party script, frame or connect host beyond the features listed there; cloud adds Clerk, Cloudflare Turnstile, PostHog (`s.budgero.app`), Umami (`budgero.app`), Quackback and Creem. Tests in `security_test.go` pin the exact policy strings.
- `CSP_CONNECT_SRC`: extra `connect-src` sources, space- or comma-separated (e.g. `http://192.168.1.50:11434` for an AI server on the LAN over plain http, which the default blocks; only loopback http is allowed by default).
- `CSP_CONNECT_STRICT=true`: drops the open `https:` source (needed by default because the AI endpoint and SimpleFIN servers are user-configured and the server never sees them). The browser then reaches only Budgero's own hosts, the feature hosts in `security.go` and `CSP_CONNECT_SRC`.
- `CSP_CLERK_FRONTEND_API` (cloud): the Clerk Frontend API host of the build's publishable key. Defaults to `clerk.budgero.app`; a build with a Clerk development key needs `<name>.clerk.accounts.dev`.

### `SELF_HOST_PUBLIC_IP`
- **Key usage**: `packages/server/internal/adapter/driving/http/handler/bank_relay.go` (`IssueBankRelayTicket`) uses it instead of `c.RealIP()` when set.
- **Purpose**: Bank-sync (Enable Banking) needs a real public IP for the `Psu-Ip-Address` header, or PSD2 ASPSPs reject the request. Behind reverse-proxy chains that never forward the true client IP (cloud-tunnel NAS appliances, some CDNs), `RealIP()` resolves to an internal hop and the frontend's `isPublicIp()` check (`packages/app/src/features/bank-sync/lib/enable-banking/tunnel.ts`) drops the header entirely. A self-hosted instance has one admin on one known IP, so they can set it explicitly as a fallback.
- Accepts either a literal IP or a DDNS hostname (e.g. `myhouse.ddns.net`) — a hostname is resolved fresh on every ticket request rather than cached, since residential connections rotate IPs and DDNS is how operators without a static IP track their own address.

### `SELFHOST_CLI_STATE_PATH`
- **Key usage**: Overrides where `budgero daemon` stores its process registry (`packages/server/cmd/selfhost/daemon.go`).
- **Purpose**: Lets operators relocate daemon metadata (e.g., when running under systemd).

### `OFFLINE_ECDSA_PRIV_PEM` / `OFFLINE_ENTITLEMENT_DEV`
- **Set by**: `packages/server/dev.js` before starting `air`.
- **Purpose**: Provision a development-only ES256 signing key and entitlement bypass so the app can test offline unlock flows without production credentials.

### `POSTHOG_KEY` / `POSTHOG_HOST`
- **Key usage**: `packages/server/cmd/shared/server.go` (`newAnalyticsSender`) wires the PostHog batch sender (`internal/adapter/driven/posthog`) into `application.AnalyticsService`.
- **Purpose**: Server-side product analytics for the cloud build (signup, subscription, push, workspace, invite and bank relay events; enum properties only, see `internal/domain/analytics`), plus one `$exception` event per 5xx response or recovered panic (PostHog error tracking: error class, Go error type, route template, method, status, request id, server version and our own stack frames; never the error message, see `internal/adapter/driving/http/middleware/errors.go`). Unset `POSTHOG_KEY` or any self-host build sends nothing. `POSTHOG_HOST` defaults to `https://eu.i.posthog.com`. Users with `is_analytics_disabled` are skipped; exceptions on unauthenticated requests are attributed to the distinct id `server`.

### `OTEL_METRICS_ENABLED` / `POSTHOG_METRICS_ENDPOINT`

- **Purpose**: Aggregate server metrics (OpenTelemetry, OTLP/HTTP every 60s) for the cloud build, sent to PostHog Metrics. Exporting needs all of `OTEL_METRICS_ENABLED=true`, `POSTHOG_METRICS_ENDPOINT` (EU: `https://eu.i.posthog.com/i/v1/metrics`) and `POSTHOG_KEY` (the project token, sent as `Authorization: Bearer`). Otherwise, and on any self-host build, the server builds no exporter and starts nothing.
- **What is sent**: request counts and latency by route template, method and status class; sync WebSocket connection attempts by outcome and open connections; mutations received/processed; catch-up requests; snapshot blob uploads by outcome with size and duration; analytics queue depth, drops and send results; Go runtime memory/goroutine/GC gauges. Resource: `service.name=budgero-server`, `service.version`. No user ids, space ids, emails, IPs or raw paths. Code: `internal/adapter/driven/otelmetrics`.

### `STATUS_API_TOKEN`

- **Key usage**: `packages/server/internal/config/config.go` (`StatusConfig`), `packages/server/internal/adapter/driving/http/handler/internal_status.go`
- **Purpose**: Turns on `GET /api/v1/internal/status` for an uptime monitor (Kener, Uptime Kuma, Better Stack keyword checks). The caller sends `Authorization: Bearer <token>`; unset, the route answers 404. The JSON holds aggregates only, no user or budget data: `version`, `uptime_s`, `db` (`ok`, `ms` of a read query), `push_queue` (`pending`, `oldest_age_s` across all users), `requests_15m` / `requests_60m` (`requests`, `server_errors`, `unauthorized_no_token` = 401s for requests sent without a token, `unauthorized_other`, `snapshot_uploads_ok`, `snapshot_uploads_failed`; in memory, so they restart from zero with the server), `sync_connections` (open sync sockets), `provider_sync` (cloud only: `last_success_age_s`, `last_ok`, `running_s` of the hourly Clerk / Lemon Squeezy sync), `disk` (`free_bytes`, `free_pct` of the file system holding `DB_PATH`; not on Windows).
- **Default**: unset.

### `SNAPSHOT_HISTORY_KEEP` / `SNAPSHOT_HISTORY_DAYS`
- **Key usage**: `packages/server/internal/config/config.go` (`SnapshotHistoryConfig`), applied by `internal/application/snapshot_history_service.go`.
- **Purpose**: Server-side workspace snapshot history, cloud and self-host alike. Every accepted snapshot upload (and every restore) moves the snapshot it replaces to `<blob dir>/history/<space_id>/<sync_version>.db` (blob dir = `budget_spaces` next to `DB_PATH`) and records it in `space_blob_history`. After each publish the server keeps the newest `SNAPSHOT_HISTORY_KEEP` entries (default `10`) plus, for the last `SNAPSHOT_HISTORY_DAYS` days (default `7`), the newest entry of each UTC day; everything else is deleted. `SNAPSHOT_HISTORY_KEEP=0` disables history (existing entries are left alone). Members list and download entries via `GET /api/v1/database/blob/history`, writers restore one via `POST /api/v1/database/blob/history/:id/restore` (`?mode=replay`, the default, re-applies the changes made after it; `?mode=reset` goes back to exactly that copy and discards them by binding it to the latest change-log position); admins via `/api/v1/admin/spaces/:space_id/blob-history`. Disk use is up to roughly (keep + days) times a workspace's snapshot size.

### Other notable server envs
- Subscription & payment (`LEMONSQUEEZY_*`), newsletter (`MAILERLITE_*`), Clerk (`CLERK_SECRET_KEY`), and URL/port (`APP_URL`, `PORT`) variables are documented in `packages/server/README.md`. While not "flags" in the feature-toggle sense, they gate integrations and should be considered when packaging alternative flavors.

---

## Mapping build scripts to flags

| Script | What it sets | Notes |
| --- | --- | --- |
| `pnpm run dev:cloud` | None (SaaS defaults) | Runs Clerk + SaaS backend locally (Vite bound to 0.0.0.0 for LAN/phone testing). |
| `pnpm run dev:selfhost` | `SELF_HOSTABLE`, `VITE_SELF_HOSTABLE`, `SELF_HOST_JWT_SECRET` | Starts the Go server in self-host mode plus Vite without Clerk; mirrors production self-host mode. |

When introducing a new flavor, ensure the frontend `VITE_*` flag and backend env var stay in sync. For example, self-host builds rely on both `VITE_SELF_HOSTABLE` (to change the UI/router) and `SELF_HOSTABLE` (to make the API issue local JWTs). Splitting them leads to master-password failures or stale OPFS data, as the runtime now stores per-flag OPFS files with a suffix (`packages/app/src/shared/runtime/app-runtime.ts`).

---

## Tips for adding new flags

1. **Define platform constants in one place.** Follow the `IS_SELF_HOSTABLE_BUILD` pattern (`packages/app/src/shared/lib/env.ts`) so components import a single boolean rather than re-reading `import.meta.env`.
2. **Plumb through dev scripts.** Update `scripts/dev-*.mjs` and relevant `package.json` scripts so contributors get the right experience without extra exports.
3. **Document the backend counterpart.** If the frontend flag expects different API responses, ensure the Go server reads a matching env var (or sets one automatically like `cmd/shared/server.go` does).
4. **Name OPFS artifacts per flavor.** Re-use `getSpaceDatabasePath` and the `_sas`/`_self_host` suffixing so cached data never bleeds between builds.

Keeping these flags in sync prevents subtle issues (wrong auth guard, stale OPFS cache, duplicate Air processes). Refer back to this document whenever you add a new flavor or troubleshoot why a build behaves differently.
