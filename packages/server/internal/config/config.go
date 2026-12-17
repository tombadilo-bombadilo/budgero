// Package config provides centralized configuration management for the server.
// All configuration is loaded from environment variables at startup.
package config

import (
	"crypto/rand"
	"fmt"
	"regexp"
	"strings"

	"github.com/caarlos0/env/v11"
)

// Config holds all application configuration.
type Config struct {
	Server       ServerConfig
	Auth         AuthConfig
	Database     DatabaseConfig
	LemonSqueezy LemonSqueezyConfig
	Creem        CreemConfig
	GooglePlay   GooglePlayConfig
	Billing      BillingConfig
	Features     FeatureConfig
	RateLimit    RateLimitConfig
	External     ExternalConfig
	WebSocket    WebSocketConfig
	Email        EmailConfig
	UpdateCheck  UpdateCheckConfig
	Analytics    AnalyticsConfig
	Metrics      MetricsConfig
	// SnapshotHistory configures server-side workspace snapshot history.
	SnapshotHistory SnapshotHistoryConfig
	Status          StatusConfig
}

// StatusConfig protects GET /api/v1/internal/status, the operational numbers
// an uptime monitor reads. Without a token the endpoint does not exist.
type StatusConfig struct {
	Token string `env:"STATUS_API_TOKEN"`
}

// SnapshotHistoryConfig controls how many replaced workspace snapshots the
// server keeps (data/budget_spaces/history/<space>/<version>.db), in SaaS and
// self-host alike. After each publish it keeps the newest Keep entries plus,
// for the last Days days, the newest entry of each UTC day. Keep = 0
// disables history entirely.
type SnapshotHistoryConfig struct {
	Keep int `env:"SNAPSHOT_HISTORY_KEEP" envDefault:"10"`
	Days int `env:"SNAPSHOT_HISTORY_DAYS" envDefault:"7"`
}

// Default snapshot history retention, used when no config is wired.
const (
	DefaultSnapshotHistoryKeep = 10
	DefaultSnapshotHistoryDays = 7
)

// MetricsConfig configures aggregate server metrics (OpenTelemetry OTLP/HTTP
// to PostHog Metrics), cloud only. Exporting needs OTEL_METRICS_ENABLED=true,
// POSTHOG_METRICS_ENDPOINT and POSTHOG_KEY; self-host never exports.
type MetricsConfig struct {
	Enabled bool `env:"OTEL_METRICS_ENABLED" envDefault:"false"`
	// Endpoint is the full OTLP/HTTP metrics URL, e.g.
	// https://eu.i.posthog.com/i/v1/metrics.
	Endpoint string `env:"POSTHOG_METRICS_ENDPOINT"`
}

// AnalyticsConfig configures server-side product analytics (cloud only).
// Unset POSTHOG_KEY, or a self-host build, disables it: nothing is sent.
type AnalyticsConfig struct {
	// PostHogKey is the PostHog project API key (same project as the app).
	PostHogKey string `env:"POSTHOG_KEY"`
	// PostHogHost is the ingestion host. Empty selects the EU cloud
	// (https://eu.i.posthog.com).
	PostHogHost string `env:"POSTHOG_HOST"`
}

// ServerConfig contains HTTP server settings.
type ServerConfig struct {
	Port       int    `env:"PORT" envDefault:"3001"`
	LogLevel   string `env:"LOG_LEVEL" envDefault:"info"`
	AppURL     string `env:"APP_URL"`
	AppBaseURL string `env:"APP_BASE_URL"`
	AppVersion string `env:"APP_VERSION"`

	// SelfHostPublicIP overrides RealIP() for the bank-relay PSU-IP-Address
	// header. Some self-host reverse-proxy chains (e.g. cloud-tunnel NAS
	// appliances) never forward the end user's real public IP, so RealIP()
	// resolves to an internal hop and banks reject the sync as "no PSU IP".
	// A single self-hosted instance has one admin on one known IP (or DDNS
	// hostname, for residential connections with a rotating IP), so they
	// can set it explicitly instead.
	SelfHostPublicIP string `env:"SELF_HOST_PUBLIC_IP"`

	// CSPConnectSrc adds sources to the CSP connect-src (space- or
	// comma-separated, e.g. "http://192.168.1.50:11434" for an AI server on
	// the LAN over plain http).
	CSPConnectSrc string `env:"CSP_CONNECT_SRC"`
	// CSPConnectStrict drops the open "https:" and loopback sources from
	// connect-src: the browser then reaches only Budgero's own hosts and
	// CSPConnectSrc. Off by default because user-configured AI endpoints and
	// SimpleFIN servers can be any https host.
	CSPConnectStrict bool `env:"CSP_CONNECT_STRICT" envDefault:"false"`
	// CSPClerkFrontendAPI is the Clerk Frontend API host the cloud build's
	// publishable key points at (cloud only; dev instances use
	// <name>.clerk.accounts.dev).
	CSPClerkFrontendAPI string `env:"CSP_CLERK_FRONTEND_API" envDefault:"clerk.budgero.app"`
}

var cspSourcePattern = regexp.MustCompile(`^(https?|wss?)://(\*\.)?[A-Za-z0-9.-]+(:([0-9]{1,5}|\*))?(/[A-Za-z0-9._~/%-]*)?$`)
var cspHostOnlyPattern = regexp.MustCompile(`^[A-Za-z0-9.-]+$`)

// CSPConnectSrcList returns CSPConnectSrc split into sources.
func (s *ServerConfig) CSPConnectSrcList() []string {
	return strings.Fields(strings.ReplaceAll(s.CSPConnectSrc, ",", " "))
}

func (s *ServerConfig) validateCSP() error {
	for _, src := range s.CSPConnectSrcList() {
		if !cspSourcePattern.MatchString(src) {
			return fmt.Errorf("CSP_CONNECT_SRC: %q is not a scheme://host[:port] source", src)
		}
	}
	if s.CSPClerkFrontendAPI != "" && !cspHostOnlyPattern.MatchString(s.CSPClerkFrontendAPI) {
		return fmt.Errorf("CSP_CLERK_FRONTEND_API: %q is not a host name", s.CSPClerkFrontendAPI)
	}
	return nil
}

// AuthConfig contains authentication and authorization settings.
type AuthConfig struct {
	// Self-host mode settings
	SelfHostable bool   `env:"SELF_HOSTABLE" envDefault:"false"`
	JWTSecret    string `env:"SELF_HOST_JWT_SECRET"`
	JWTTTLHours  int    `env:"SELF_HOST_JWT_TTL_HOURS" envDefault:"24"`

	// Clerk (SaaS mode) settings
	ClerkSecretKey string `env:"CLERK_SECRET_KEY"`
	ClerkJWTLeeway int    `env:"CLERK_JWT_LEEWAY_SECONDS" envDefault:"10"`
	// OAuth web client ID that the mobile app's Google ID tokens are issued
	// for. Empty turns native Google sign-in off.
	GoogleSignInClientID string `env:"GOOGLE_SIGNIN_CLIENT_ID"`

	// Admin access
	AdminEmails []string `env:"ADMIN_EMAILS" envSeparator:","`
}

// DatabaseConfig contains database settings.
type DatabaseConfig struct {
	Path string `env:"DB_PATH" envDefault:"data/budgero.db"`
}

// LemonSqueezyConfig contains payment provider settings.
type LemonSqueezyConfig struct {
	APIKey            string   `env:"LEMONSQUEEZY_API_KEY"`
	StoreID           string   `env:"LEMONSQUEEZY_STORE_ID"`
	WebhookSecret     string   `env:"LEMONSQUEEZY_WEBHOOK_SECRET"`
	TestMode          bool     `env:"LEMONSQUEEZY_TEST_MODE" envDefault:"false"`
	VisibleVariantIDs []string `env:"LEMONSQUEEZY_VISIBLE_VARIANT_IDS" envSeparator:","`
	// LegacyUserIDs is an allow-list of user IDs that retain access to legacy
	// (grandfathered) variants even after the main catalog hides them. When a
	// user in this list loads /subscription/plans, any variant listed in
	// LegacyVariantIDs is surfaced in addition to the normally-visible set.
	LegacyUserIDs []string `env:"LEMONSQUEEZY_LEGACY_USER_IDS" envSeparator:","`
	// LegacyVariantIDs lists the grandfathered variants that remain visible to
	// users in LegacyUserIDs. These variants should stay *enabled* in the
	// LemonSqueezy dashboard — disabling them in LS blocks checkout entirely,
	// so the allow-list would become decorative.
	LegacyVariantIDs []string `env:"LEMONSQUEEZY_LEGACY_VARIANT_IDS" envSeparator:","`
}

// CreemConfig contains Creem settings. The API key's prefix picks the
// environment: creem_test_… is test mode (test-api.creem.io).
type CreemConfig struct {
	APIKey        string `env:"CREEM_API_KEY"`
	WebhookSecret string `env:"CREEM_WEBHOOK_SECRET"`
	// VisibleProductIDs lists the products offered in the plan picker and
	// allowed for checkout and plan changes. Empty allows every active
	// recurring product.
	VisibleProductIDs []string `env:"CREEM_VISIBLE_PRODUCT_IDS" envSeparator:","`
	// APIBaseURL overrides the API host picked from the key (tests).
	APIBaseURL string `env:"CREEM_API_BASE_URL"`
}

// Enabled reports whether Creem is configured.
func (c *CreemConfig) Enabled() bool { return c.APIKey != "" }

// IsTest reports whether the key is a test-mode key.
func (c *CreemConfig) IsTest() bool { return strings.HasPrefix(c.APIKey, "creem_test_") }

// GooglePlayConfig contains the settings for subscriptions bought in the
// Android app.
type GooglePlayConfig struct {
	// ServiceAccountJSON is the key file of a Google Cloud service account that
	// is invited in Play Console. Empty turns Google Play purchases off.
	ServiceAccountJSON string `env:"GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"`
	PackageName        string `env:"GOOGLE_PLAY_PACKAGE_NAME" envDefault:"app.budgero.mobile"`
	ProductID          string `env:"GOOGLE_PLAY_PRODUCT_ID" envDefault:"budgero_cloud"`
	// PushAudience and PushServiceAccount identify the Pub/Sub push
	// subscription that delivers real-time developer notifications. Without
	// both, the webhook is off and the hourly sync picks up changes.
	PushAudience       string `env:"GOOGLE_PLAY_PUSH_AUDIENCE"`
	PushServiceAccount string `env:"GOOGLE_PLAY_PUSH_SERVICE_ACCOUNT"`
	// APIBaseURL overrides the Google API host (tests).
	APIBaseURL string `env:"GOOGLE_PLAY_API_BASE_URL"`
}

// Enabled reports whether Google Play purchases are configured.
func (c *GooglePlayConfig) Enabled() bool { return c.ServiceAccountJSON != "" }

// WebhookEnabled reports whether Pub/Sub pushes can be verified.
func (c *GooglePlayConfig) WebhookEnabled() bool {
	return c.PushAudience != "" && c.PushServiceAccount != ""
}

// BillingConfig picks the provider for new checkouts.
type BillingConfig struct {
	// CheckoutProvider is "creem" or "lemonsqueezy". Empty picks Creem when
	// it is configured, else Lemon Squeezy.
	CheckoutProvider string `env:"BILLING_CHECKOUT_PROVIDER"`
	// LedgerIncludeTest keeps provider test-mode payments and subscriptions
	// in the admin revenue page (QA stacks on sandbox keys). Off in prod.
	LedgerIncludeTest bool `env:"BILLING_LEDGER_INCLUDE_TEST"`
}

// FeatureConfig contains feature flags and feature-specific settings.
type FeatureConfig struct {

	// Early access

	// Trial
	TrialDurationDays int `env:"TRIAL_DURATION_DAYS" envDefault:"35"`

	// DevToolsEnabled exposes development-only endpoints (force-unlock /
	// reset trial state) intended for QA in non-production deployments.
	// MUST stay false in production.
	DevToolsEnabled bool `env:"DEV_TOOLS_ENABLED" envDefault:"false"`

	// DisableRegistration blocks public self-host signup (/auth/local/register).
	// Set to true on an internet-exposed instance and create users via the
	// admin CLI instead.
	DisableRegistration bool `env:"DISABLE_REGISTRATION" envDefault:"false"`
}

// RateLimitConfig contains rate limiting settings.
type RateLimitConfig struct {
	RPS        float64 `env:"RATE_LIMIT_RPS" envDefault:"50"`
	Burst      int     `env:"RATE_LIMIT_BURST" envDefault:"100"`
	ExpiresMin int     `env:"RATE_LIMIT_EXPIRES_MIN" envDefault:"3"`
}

// ExternalConfig contains external service settings.
type ExternalConfig struct {
	// Currency exchange: base URL template for the fawazahmed0/exchange-api
	// dataset ("{date}" is substituted). Empty selects the public jsDelivr
	// CDN; self-hosters can point it at a private mirror.
	CurrencyAPIBaseURL string `env:"CURRENCY_API_BASE_URL"`

	// Newsletter

	// Offline mode signing
	OfflineECDSAPrivPEM  string `env:"OFFLINE_ECDSA_PRIV_PEM"`
	OfflineECDSAPrivPath string `env:"OFFLINE_ECDSA_PRIV_PATH"`
}

// UpdateCheckConfig controls the outbound "is there a newer release" lookup.
// Self-host servers ask the Budgero cloud endpoint (sending only their
// version, build sha and type — that request is also the anonymous install
// ping); the cloud server reads the release bucket directly.
type UpdateCheckConfig struct {
	// Disabled turns the outbound lookup off entirely; /version/latest then
	// reports the running build as latest and nothing ever leaves the server.
	Disabled bool `env:"UPDATE_CHECK_DISABLED" envDefault:"false"`
	// URL overrides the default source (cloud version endpoint on self-host,
	// release bucket on SaaS).
	URL string `env:"UPDATE_CHECK_URL"`
}

// WebSocketConfig contains WebSocket settings.
type WebSocketConfig struct {
	AllowedOrigins []string `env:"WEBSOCKET_ALLOWED_ORIGINS" envSeparator:","`
}

// EmailConfig contains transactional + marketing email settings.
// The welcome email gets Reply-To; the marketing emails (inactivity,
// trial-ended) do not — their footer points users at hello@ instead.
type EmailConfig struct {
	ResendAPIKey string `env:"RESEND_API_KEY"`
	FromAddress  string `env:"EMAIL_FROM" envDefault:"Budgero <updates@updates.budgero.app>"`
	ReplyTo      string `env:"EMAIL_REPLY_TO" envDefault:"hello@budgero.app"`
	Enabled      bool   `env:"EMAIL_ENABLED" envDefault:"true"`
	DryRun       bool   `env:"EMAIL_DRY_RUN" envDefault:"false"`
	// AppURL is the base URL used in email CTAs. Intentionally decoupled
	// from Server.AppURL (which is "http://localhost:5173" in dev) so
	// emails sent from a dev box still link to the real app.
	AppURL string `env:"EMAIL_APP_URL" envDefault:"https://my.budgero.app"`
}

// Load reads configuration from environment variables.
// It returns an error if required configuration is missing or invalid.
func Load() (*Config, error) {
	cfg := &Config{}

	if err := env.Parse(cfg); err != nil {
		return nil, fmt.Errorf("failed to parse config: %w", err)
	}

	// Post-processing: trim whitespace from admin emails
	for i, email := range cfg.Auth.AdminEmails {
		cfg.Auth.AdminEmails[i] = strings.TrimSpace(strings.ToLower(email))
	}

	// Post-processing: trim whitespace from variant IDs
	for i, id := range cfg.LemonSqueezy.VisibleVariantIDs {
		cfg.LemonSqueezy.VisibleVariantIDs[i] = strings.TrimSpace(id)
	}
	for i, id := range cfg.LemonSqueezy.LegacyUserIDs {
		cfg.LemonSqueezy.LegacyUserIDs[i] = strings.TrimSpace(id)
	}
	for i, id := range cfg.LemonSqueezy.LegacyVariantIDs {
		cfg.LemonSqueezy.LegacyVariantIDs[i] = strings.TrimSpace(id)
	}
	for i, id := range cfg.Creem.VisibleProductIDs {
		cfg.Creem.VisibleProductIDs[i] = strings.TrimSpace(id)
	}

	// Default WebSocket origins to AppURL if not specified
	if len(cfg.WebSocket.AllowedOrigins) == 0 && cfg.Server.AppURL != "" {
		cfg.WebSocket.AllowedOrigins = []string{cfg.Server.AppURL}
	}

	// Generate JWT secret if not provided in self-host mode
	if cfg.Auth.SelfHostable && cfg.Auth.JWTSecret == "" {
		cfg.Auth.JWTSecret = generateSecureSecret()
	}

	return cfg, nil
}

// Validate performs additional validation beyond env parsing.
func (c *Config) Validate() error {
	// In SaaS mode, Clerk secret is required
	if !c.Auth.SelfHostable && c.Auth.ClerkSecretKey == "" {
		return fmt.Errorf("CLERK_SECRET_KEY is required in SaaS mode")
	}
	if err := c.Server.validateCSP(); err != nil {
		return err
	}

	return nil
}

// IsSelfHost returns true if running in self-hosted mode.
func (c *Config) IsSelfHost() bool {
	return c.Auth.SelfHostable
}

// IsAdmin checks if an email is in the admin list.
func (c *Config) IsAdmin(email string) bool {
	if len(c.Auth.AdminEmails) == 0 {
		return false
	}
	normalized := strings.TrimSpace(strings.ToLower(email))
	for _, admin := range c.Auth.AdminEmails {
		if admin == normalized {
			return true
		}
	}
	return false
}

// HasLemonSqueezy returns true if LemonSqueezy is configured.
func (c *Config) HasLemonSqueezy() bool {
	return c.LemonSqueezy.APIKey != ""
}

// HasEmail returns true if transactional email is enabled and the Resend
// API key is set. Scheduler and per-event sends short-circuit when false.
func (c *Config) HasEmail() bool {
	return c.Email.Enabled && c.Email.ResendAPIKey != ""
}

// generateSecureSecret generates a secure random secret for JWT signing.
func generateSecureSecret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err == nil {
		return fmt.Sprintf("%x", b)
	}
	// Never fall back to a guessable, pid/time-derived signing key — fail loudly
	// instead of booting with a forgeable JWT secret.
	panic("cannot generate JWT signing secret: no source of randomness available")
}
