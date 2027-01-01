// Package handler provides HTTP request handlers for the API.
package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	clerkadapter "budgero-server/internal/adapter/driven/clerk"
	"budgero-server/internal/adapter/driven/creem"
	"budgero-server/internal/adapter/driven/google"
	"budgero-server/internal/adapter/driven/googleplay"
	"budgero-server/internal/adapter/driven/lemonsqueezy"
	"budgero-server/internal/adapter/driving/http/bankrelay"
	"budgero-server/internal/adapter/driving/http/middleware"
	synchub "budgero-server/internal/adapter/driving/http/websocket"
	"budgero-server/internal/application"
	"budgero-server/internal/application/email"
	"budgero-server/internal/config"
	"budgero-server/internal/domain"
	"budgero-server/internal/domain/analytics"
	"budgero-server/internal/port/driven/external"
	"budgero-server/internal/port/driving"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// Options configures the handlers.
type Options struct {
	SelfHost             bool
	RegistrationDisabled func() (bool, error)
	Config               *config.Config
	// Email is the transactional email service. Optional — nil when email is
	// disabled (self-host, missing RESEND_API_KEY). When present, it's wired
	// into ClerkSync so the welcome email fires on user creation.
	Email *email.Service
	// LatestVersion resolves the latest published release. Optional — nil
	// (update check disabled, APP_LATEST_VERSION pinned, tests) makes
	// /version/latest fall back to the build version.
	LatestVersion LatestVersionSource
	// BankRelay serves the opaque bank sync tunnel. Optional — nil builds one
	// with production settings (Enable Banking only).
	BankRelay *bankrelay.Relay
	// Telemetry records aggregate sync metrics. Optional — nil records nothing.
	Telemetry external.SyncTelemetry
}

// Handlers contains HTTP request handlers for the API.
type Handlers struct {
	// ledgerLastSync is when the billing ledger last synced (nil: not yet).
	ledgerLastSync       atomic.Pointer[time.Time]
	registrationDisabled func() (bool, error)
	cfg                  *config.Config
	services             *application.Services
	usecases             *application.Usecases
	syncHub              *synchub.Hub
	subscriptionSvc      *SubscriptionService
	allowedVariantIDs    map[string]struct{}
	legacyUserIDs        map[string]struct{}
	legacyVariantIDs     map[string]struct{}
	// visiblePlans lists the plans offered per managed provider; a missing
	// or empty entry allows every active plan.
	visiblePlans         map[string]map[string]struct{}
	subscriptionsEnabled bool
	selfHostMode         bool
	latestVersion        LatestVersionSource
	email                *email.Service
	bankRelay            *bankrelay.Relay
	blobLocks            spaceBlobLocks
	behind               behindSessions
	telemetry            external.SyncTelemetry
	ops                  *middleware.OpsWindow
	accessKeyAuth        *middleware.AccessKeyAuth
	pairingLimiter       *middleware.IPLimiter
	providerSync         providerSyncState
	startedAt            time.Time
	googleVerifier       googleTokenVerifier
	ticketIssuer         signInTicketIssuer
}

// NewHandlers creates a new Handlers instance.
func NewHandlers(services *application.Services, syncHub *synchub.Hub, opts Options) *Handlers {
	subscriptionSvc := NewSubscriptionService(services.Entitlement, services.User, opts.Config, !opts.SelfHost)
	subscriptionSvc.analytics = services.Analytics
	usecases := application.NewUsecases(
		services.User,
		services.Space,
		services.Credential,
		services.Entitlement,
		services.Push,
		services.Admin,
		opts.Config,
	)
	if opts.Email != nil {
		usecases.ClerkSync.SetEmailService(opts.Email)
	}

	var variantIDs map[string]struct{}
	var legacyUsers map[string]struct{}
	var legacyVariants map[string]struct{}
	visiblePlans := map[string]map[string]struct{}{}
	if opts.Config != nil {
		visiblePlans[domain.PaymentProviderCreem] = parseVariantIDList(opts.Config.Creem.VisibleProductIDs)
		variantIDs = parseVariantIDList(opts.Config.LemonSqueezy.VisibleVariantIDs)
		legacyUsers = parseVariantIDList(opts.Config.LemonSqueezy.LegacyUserIDs)
		legacyVariants = parseVariantIDList(opts.Config.LemonSqueezy.LegacyVariantIDs)
	}

	bankRelay := opts.BankRelay
	if bankRelay == nil {
		bankRelay = bankrelay.New(&bankrelay.Options{})
	}

	var telemetry external.SyncTelemetry = external.NoopTelemetry{}
	if opts.Telemetry != nil {
		telemetry = opts.Telemetry
	}

	var googleVerifier googleTokenVerifier
	var ticketIssuer signInTicketIssuer
	if !opts.SelfHost && opts.Config != nil && opts.Config.Auth.GoogleSignInClientID != "" {
		googleVerifier = google.NewIDTokenVerifier(opts.Config.Auth.GoogleSignInClientID)
		ticketIssuer = clerkadapter.NewTicketIssuer(opts.Config)
	}

	return &Handlers{
		googleVerifier:       googleVerifier,
		ticketIssuer:         ticketIssuer,
		telemetry:            telemetry,
		bankRelay:            bankRelay,
		cfg:                  opts.Config,
		services:             services,
		usecases:             usecases,
		syncHub:              syncHub,
		subscriptionSvc:      subscriptionSvc,
		allowedVariantIDs:    variantIDs,
		legacyUserIDs:        legacyUsers,
		legacyVariantIDs:     legacyVariants,
		visiblePlans:         visiblePlans,
		subscriptionsEnabled: !opts.SelfHost,
		selfHostMode:         opts.SelfHost,
		registrationDisabled: opts.RegistrationDisabled,
		latestVersion:        opts.LatestVersion,
		email:                opts.Email,
		startedAt:            time.Now(),
		accessKeyAuth:        middleware.NewAccessKeyAuth(services.AccessKey, !opts.SelfHost),
		pairingLimiter:       middleware.NewIPLimiter(middleware.PairingFetchesPerMinute),
	}
}

// SetOpsWindow gives the internal status endpoint the last hour of request
// outcomes (fed by middleware.OpsStats). Without it no request numbers are reported.
func (h *Handlers) SetOpsWindow(w *middleware.OpsWindow) {
	h.ops = w
}

// parseVariantIDList builds a lookup map from a slice of variant IDs.
func parseVariantIDList(ids []string) map[string]struct{} {
	if len(ids) == 0 {
		return nil
	}

	allowed := make(map[string]struct{})
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		allowed[id] = struct{}{}
	}

	if len(allowed) == 0 {
		return nil
	}

	return allowed
}

// track records a product analytics event. Safe when analytics is not wired.
func (h *Handlers) track(userID string, event analytics.Event) {
	if h.services != nil && h.services.Analytics != nil {
		h.services.Analytics.Track(userID, event)
	}
}

// analyticsEnabled reports whether events leave the server, so handlers can
// skip queries that only feed event properties.
func (h *Handlers) analyticsEnabled() bool {
	return h.services != nil && h.services.Analytics != nil && h.services.Analytics.Enabled()
}

func (h *Handlers) ensureSelfHostMode() error {
	if h.selfHostMode {
		return nil
	}
	return echo.NewHTTPError(http.StatusNotFound, "endpoint unavailable")
}

// parseRFC3339Time safely parses an optional RFC3339 time string pointer.
func parseRFC3339Time(s *string) *time.Time {
	if s == nil || *s == "" {
		return nil
	}
	if t, err := time.Parse(time.RFC3339, *s); err == nil {
		return &t
	}
	return nil
}

// mapServiceError maps service-layer errors to HTTP errors.
func mapServiceError(err error) error {
	if err == nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "unknown error")
	}
	if errors.Is(err, domain.ErrSpaceAccessDenied) {
		return echo.NewHTTPError(http.StatusForbidden, "space access denied")
	}
	if errors.Is(err, domain.ErrSpaceNotFound) {
		return echo.NewHTTPError(http.StatusNotFound, "space not found")
	}
	if errors.Is(err, domain.ErrSpaceMemberLimitReached) {
		return echo.NewHTTPError(http.StatusConflict, "collaborator seat limit reached")
	}
	if errors.Is(err, domain.ErrInviteNotFound) {
		return echo.NewHTTPError(http.StatusNotFound, "invite not found")
	}
	if errors.Is(err, domain.ErrInviteExpired) {
		return echo.NewHTTPError(http.StatusGone, "invite expired")
	}
	if errors.Is(err, domain.ErrInviteMissingBundle) {
		return echo.NewHTTPError(http.StatusConflict, "invite bundle missing")
	}
	if errors.Is(err, domain.ErrCollaborationRestricted) {
		return echo.NewHTTPError(http.StatusForbidden, "collaboration access restricted")
	}
	if errors.Is(err, domain.ErrUserNotFound) {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}
	if errors.Is(err, domain.ErrInvalidSettlementFingerprint) {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid settlement fingerprint")
	}
	if errors.Is(err, domain.ErrSettlementApprovalLimitReached) {
		return echo.NewHTTPError(http.StatusConflict, "settlement approval limit reached")
	}
	// Don't leak raw internal/driver error strings to clients: the central
	// error handler logs and reports the cause, the client gets a fixed message.
	return internalErr("internal server error", err)
}

// internalErr is the 500 the client sees (fixed public message) with cause
// attached for the central error handler to log and report. Handlers use it
// instead of logging next to a 500 return.
func internalErr(publicMsg string, cause error) *echo.HTTPError {
	return middleware.InternalError(http.StatusInternalServerError, publicMsg, cause)
}

// SubscriptionService handles subscription-related operations.
type SubscriptionService struct {
	entitlements driving.EntitlementService
	users        driving.UserService
	cfg          *config.Config
	client       *lemonsqueezy.Client
	cache        *lemonsqueezy.ProductCache
	ls           external.PaymentProvider
	// creem is nil unless configured (CREEM_API_KEY). managed holds the
	// configured managed providers by name.
	creem *creem.PaymentProvider
	// googlePlay is nil unless configured (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON).
	// googlePushVerifier is nil unless its webhook is configured too.
	googlePlay           *googleplay.PaymentProvider
	googlePushVerifier   googleTokenVerifier
	managed              map[string]external.SubscriptionManager
	variants             map[string]*variantCache
	checkoutProvider     string
	subscriptionsEnabled bool
	analytics            driving.AnalyticsTracker
}

// RevenueStats contains MRR and total revenue data.
type RevenueStats struct {
	MRR          int `json:"mrr"`
	TotalRevenue int `json:"totalRevenue"`
}

// NewSubscriptionService creates a new SubscriptionService.
func NewSubscriptionService(entitlements driving.EntitlementService, users driving.UserService, cfg *config.Config, subscriptionsEnabled bool) *SubscriptionService {
	if !subscriptionsEnabled {
		return &SubscriptionService{
			entitlements:         entitlements,
			users:                users,
			cfg:                  cfg,
			subscriptionsEnabled: false,
		}
	}

	client := lemonsqueezy.NewClientWithConfig(cfg)
	cache := lemonsqueezy.NewProductCache(client)

	svc := &SubscriptionService{
		entitlements:         entitlements,
		users:                users,
		cfg:                  cfg,
		client:               client,
		cache:                cache,
		ls:                   lemonsqueezy.NewPaymentProvider(client),
		subscriptionsEnabled: true,
	}
	svc.managed = map[string]external.SubscriptionManager{}
	svc.variants = map[string]*variantCache{}
	if cfg != nil && cfg.Creem.Enabled() {
		svc.creem = creem.NewPaymentProvider(creem.NewClientWithConfig(cfg), cfg.Server.AppURL)
		svc.managed[domain.PaymentProviderCreem] = svc.creem
		svc.variants[domain.PaymentProviderCreem] = &variantCache{}
	}
	svc.setUpGooglePlay(cfg)
	svc.checkoutProvider = pickCheckoutProvider(cfg, svc.managed)
	log.Info().Str("checkout_provider", svc.checkoutProvider).
		Bool("creem", svc.creem != nil).
		Bool("google_play", svc.googlePlay != nil).
		Msg("Billing providers configured")

	// Prefetch products on startup (non-blocking). Without an API key (dev,
	// QA, Creem-only servers) there is nothing to fetch.
	if !client.Configured() {
		log.Info().Msg("LemonSqueezy not configured; skipping product prefetch")
		return svc
	}
	go func() {
		log.Info().Msg("Prefetching LemonSqueezy products...")
		if err := cache.Prefetch(); err != nil {
			log.Error().Err(err).Msg("Failed to prefetch products (will retry on first request)")
		} else {
			log.Info().Msg("Successfully prefetched LemonSqueezy products")
		}
	}()

	return svc
}

// IsEnabled returns whether subscription management is enabled.
func (s *SubscriptionService) IsEnabled() bool {
	return s.subscriptionsEnabled
}

// Client returns the underlying LemonSqueezy client.
func (s *SubscriptionService) Client() *lemonsqueezy.Client {
	return s.client
}

// GetRevenueStats fetches MRR and total revenue from LemonSqueezy customers.
func (s *SubscriptionService) GetRevenueStats() (*RevenueStats, error) {
	if !s.subscriptionsEnabled {
		return &RevenueStats{}, nil
	}

	customers, err := s.client.GetCustomers()
	if err != nil {
		return nil, err
	}

	stats := &RevenueStats{}
	for _, customer := range customers {
		stats.MRR += customer.Attributes.MonthlyRecurringRevenueCents
		stats.TotalRevenue += customer.Attributes.TotalRevenueCents
	}

	return stats, nil
}

// CreateCheckoutWith starts a checkout with the given provider.
func (s *SubscriptionService) CreateCheckoutWith(provider, userID, userEmail, variantID string) (*external.Checkout, error) {
	if !s.subscriptionsEnabled {
		return nil, errors.New("subscriptions are not enabled")
	}
	if m := s.manager(provider); m != nil {
		co, err := m.CreateCheckout(userID, userEmail, variantID)
		if err == nil && !m.IsSandbox() {
			s.trackCheckout(userID, provider, variantID)
		}
		return co, err
	}
	if provider != domain.PaymentProviderLemonSqueezy {
		return nil, errProviderNotConfigured
	}
	co, err := s.ls.CreateCheckout(userID, userEmail, variantID)
	if err == nil {
		s.trackCheckout(userID, provider, variantID)
	}
	return co, err
}

// trackCheckout records checkout_started. The plan comes from the plan
// cache (the plans page has just filled it).
func (s *SubscriptionService) trackCheckout(userID, provider, variantID string) {
	if s.analytics == nil || !s.analytics.Enabled() {
		return
	}
	plan := analytics.PlanUnknown
	if provider == domain.PaymentProviderLemonSqueezy {
		plan = s.planFor(variantID, "")
	} else if variants, err := s.GetVariants(provider); err == nil {
		for _, v := range variants {
			if v.ID == variantID {
				plan = analytics.PlanFromInterval(v.Interval)
				break
			}
		}
	}
	s.analytics.Track(userID, analytics.CheckoutStarted(plan, analytics.BillingProviderFrom(provider)))
}

// AvailableProviders lists the configured checkout providers (dev picker).
func (s *SubscriptionService) AvailableProviders() []string {
	var out []string
	for _, p := range []string{domain.PaymentProviderCreem} {
		if s.manager(p) != nil {
			out = append(out, p)
		}
	}
	if s.cfg != nil && s.cfg.LemonSqueezy.APIKey != "" {
		out = append(out, domain.PaymentProviderLemonSqueezy)
	}
	return out
}

// GetSubscription fetches subscription details from the user's provider.
func (s *SubscriptionService) GetSubscription(user *domain.User) (*external.SubscriptionDetails, error) {
	p, err := s.providerFor(user)
	if err != nil {
		return nil, err
	}
	return p.GetSubscription(*user.SubscriptionID)
}

// GetCustomerPortalURL gets a customer portal URL from the user's provider.
func (s *SubscriptionService) GetCustomerPortalURL(ctx context.Context, user *domain.User) (string, error) {
	if !s.subscriptionsEnabled {
		return "", errors.New("subscriptions are not enabled")
	}
	if m := s.manager(user.PaymentProvider); m != nil {
		return s.managedPortalURL(ctx, m, user)
	}
	subscriptionID, customerID := user.SubscriptionID, user.CustomerID

	// Try subscription ID first
	if subscriptionID != nil && *subscriptionID != "" {
		url, err := s.client.GetCustomerPortalURLFromSubscription(*subscriptionID)
		if err == nil {
			return url, nil
		}
	}

	// Fall back to customer ID
	if customerID != nil && *customerID != "" {
		return s.client.GetCustomerPortalURL(*customerID)
	}

	return "", errors.New("no subscription or customer ID available")
}

// CancelSubscription cancels a subscription.
func (s *SubscriptionService) CancelSubscription(ctx context.Context, userID, subscriptionID string) error {
	if !s.subscriptionsEnabled {
		return errors.New("subscriptions are not enabled")
	}

	if err := s.client.CancelSubscription(subscriptionID); err != nil {
		return err
	}

	// Update local status
	return s.entitlements.UpdateStatus(ctx, userID, lemonsqueezy.StatusCancelled, nil, nil)
}

// ResumeSubscription resumes a cancelled subscription.
func (s *SubscriptionService) ResumeSubscription(ctx context.Context, userID, subscriptionID string, currentTrialEndsAt *time.Time) error {
	if !s.subscriptionsEnabled {
		return errors.New("subscriptions are not enabled")
	}

	if err := s.client.ResumeSubscription(subscriptionID); err != nil {
		return err
	}

	// Fetch the updated subscription details
	subDetails, err := s.client.GetSubscription(subscriptionID)
	if err != nil {
		// Still update status even if we can't get the details
		var resumedStatus string
		if currentTrialEndsAt != nil && currentTrialEndsAt.After(time.Now()) {
			resumedStatus = lemonsqueezy.StatusTrialing
		} else {
			resumedStatus = lemonsqueezy.StatusActive
		}
		return s.entitlements.UpdateStatus(ctx, userID, resumedStatus, nil, nil)
	}

	// Parse dates
	var currentPeriodEnd *time.Time
	if subDetails.CurrentPeriodEnd != nil && *subDetails.CurrentPeriodEnd != "" {
		if t, parseErr := time.Parse(time.RFC3339, *subDetails.CurrentPeriodEnd); parseErr == nil {
			currentPeriodEnd = &t
		}
	}

	var trialEndsAt *time.Time
	if subDetails.TrialEndsAt != nil && *subDetails.TrialEndsAt != "" {
		if t, parseErr := time.Parse(time.RFC3339, *subDetails.TrialEndsAt); parseErr == nil {
			trialEndsAt = &t
		}
	}

	variantID := subDetails.VariantID
	return s.entitlements.ResumeSubscription(ctx, userID, subDetails.Status, currentPeriodEnd, &variantID, trialEndsAt)
}

// UpdatePlan changes the subscription to a different plan.
func (s *SubscriptionService) UpdatePlan(ctx context.Context, userID, subscriptionID, newVariantID, currentStatus string, currentSubID, currentCustomerID *string, currentEnds, currentTrialEnds *time.Time) error {
	if !s.subscriptionsEnabled {
		return errors.New("subscriptions are not enabled")
	}

	if err := s.client.UpdateSubscriptionPlan(subscriptionID, newVariantID); err != nil {
		return err
	}

	// Update local variant ID
	return s.entitlements.UpdateSubscription(ctx, userID, &domain.SubscriptionUpdate{
		Status:           currentStatus,
		SubscriptionID:   currentSubID,
		CustomerID:       currentCustomerID,
		VariantID:        &newVariantID,
		SubscriptionEnds: currentEnds,
		TrialEnds:        currentTrialEnds,
		PaymentProvider:  domain.PaymentProviderLemonSqueezy,
	})
}

// GetInvoices retrieves all invoices for the user's subscription.
func (s *SubscriptionService) GetInvoices(user *domain.User) ([]external.Invoice, error) {
	p, err := s.providerFor(user)
	if err != nil {
		return nil, err
	}
	return p.GetSubscriptionInvoices(*user.SubscriptionID)
}

// GetVariants returns the plans of the given provider (cached).
func (s *SubscriptionService) GetVariants(provider string) ([]external.Variant, error) {
	if !s.subscriptionsEnabled {
		return nil, errors.New("subscriptions are not enabled")
	}
	if provider != domain.PaymentProviderLemonSqueezy {
		m := s.manager(provider)
		if m == nil {
			return nil, errProviderNotConfigured
		}
		return s.variants[provider].get(func() ([]external.Variant, error) { return m.GetVariants("") })
	}
	variants, err := s.cache.GetVariants()
	if err != nil {
		return nil, err
	}
	out := make([]external.Variant, len(variants))
	for i, v := range variants {
		out[i] = external.Variant{
			ID:             v.ID,
			ProductID:      v.ProductID,
			Name:           v.Name,
			Description:    v.Description,
			Price:          v.Price,
			PriceFormatted: v.PriceFormatted,
			Interval:       v.Interval,
			IntervalCount:  v.IntervalCount,
			IsSubscription: v.IsSubscription,
			Sort:           v.Sort,
		}
	}
	return out, nil
}

// maxWebhookBodyBytes caps how much of an unauthenticated webhook body is read
// before its signature is checked. LemonSqueezy payloads are a few KB.
const maxWebhookBodyBytes int64 = 1 << 20

// HandleWebhook processes incoming webhook events from LemonSqueezy.
//
// Delivery contract: a 2xx tells LemonSqueezy the event is done, anything else
// makes it retry. So processing failures return 500 (a lost order_created or
// subscription_created would otherwise leave a paying customer without access),
// while unknown/ignored event types return 200. Every handler writes absolute
// state (no counters or toggles), so re-delivering an event is safe.
func (s *SubscriptionService) HandleWebhook(c echo.Context) error {
	if !s.subscriptionsEnabled {
		return echo.NewHTTPError(http.StatusNotFound, "subscriptions are disabled")
	}

	body, err := readLimitedBody(c, maxWebhookBodyBytes, "webhook body too large", "Failed to read request body")
	if err != nil {
		log.Error().Err(err).Msg("Failed to read webhook body")
		return err
	}

	// Verify signature
	signature := c.Request().Header.Get("X-Signature")
	if signature == "" {
		log.Warn().Msg("Missing webhook signature")
		return echo.NewHTTPError(http.StatusUnauthorized, "Missing signature")
	}

	if !s.client.VerifyWebhookSignature(body, signature) {
		log.Warn().Msg("Invalid webhook signature")
		return echo.NewHTTPError(http.StatusUnauthorized, "Invalid signature")
	}

	// Parse the event
	var event lemonsqueezy.WebhookEvent
	if err = json.Unmarshal(body, &event); err != nil {
		log.Error().Err(err).Msg("Failed to parse webhook event")
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid event format")
	}

	log.Info().
		Str("event", event.Meta.EventName).
		Str("user_id", event.Meta.CustomData.UserID).
		Str("subscription_id", event.Data.ID).
		Str("status", event.Data.Attributes.Status).
		Msg("Processing webhook event")

	ctx := c.Request().Context()

	// Process based on event type
	switch event.Meta.EventName {
	case "subscription_created":
		err = s.handleSubscriptionCreated(ctx, &event)
	case "subscription_updated":
		err = s.handleSubscriptionUpdated(ctx, &event)
	case "subscription_cancelled":
		err = s.handleSubscriptionCancelled(ctx, &event)
	case "subscription_resumed":
		err = s.handleSubscriptionResumed(ctx, &event)
	case "subscription_expired":
		err = s.handleSubscriptionExpired(ctx, &event)
	case "subscription_payment_failed":
		err = s.handlePaymentFailed(ctx, &event)
	case "order_created":
		err = s.handleOrderCreated(ctx, &event)
	case "subscription_payment_success":
		s.trackRenewal(ctx, &event)
	default:
		log.Info().Str("event", event.Meta.EventName).Msg("Unhandled webhook event type")
	}

	if errors.Is(err, errDeletedUser) {
		log.Info().Str("event", event.Meta.EventName).Str("subscription_id", event.Data.ID).Msg("Webhook: ended subscription of a deleted user, ignored")
		err = nil
	}
	if errors.Is(err, errOtherProvider) {
		log.Info().
			Str("event", event.Meta.EventName).
			Str("user_id", event.Meta.CustomData.UserID).
			Str("subscription_id", event.Data.ID).
			Msg("Ignoring LemonSqueezy webhook for a user now billed by another provider")
		return c.JSON(http.StatusOK, map[string]bool{"success": true})
	}
	if err != nil {
		log.Error().
			Err(err).
			Str("event", event.Meta.EventName).
			Str("user_id", event.Meta.CustomData.UserID).
			Str("subscription_id", event.Data.ID).
			Msg("Failed to process webhook event; returning 500 so LemonSqueezy retries")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to process webhook event")
	}

	s.trackWebhook(&event)

	return c.JSON(http.StatusOK, map[string]bool{"success": true})
}

// trackWebhook records subscription_started / subscription_canceled once the
// event was applied. Test-mode events are not tracked.
func (s *SubscriptionService) trackWebhook(event *lemonsqueezy.WebhookEvent) {
	if s.analytics == nil || !s.analytics.Enabled() || event.Meta.TestMode || event.Data.Attributes.TestMode {
		return
	}
	userID := event.Meta.CustomData.UserID
	plan := s.planFor(fmt.Sprintf("%d", event.Data.Attributes.VariantID), event.Data.Attributes.VariantName)
	switch event.Meta.EventName {
	case "subscription_created":
		s.analytics.Track(userID, analytics.SubscriptionStarted(plan, analytics.Price{}))
	case "subscription_cancelled":
		s.analytics.Track(userID, analytics.SubscriptionCanceled(plan))
	}
}

// trackRenewal records subscription_renewed for renewal payments. The invoice
// payload carries no variant, so the plan comes from the user's stored
// variant. Analytics-only: it never fails the webhook.
func (s *SubscriptionService) trackRenewal(ctx context.Context, event *lemonsqueezy.WebhookEvent) {
	if s.analytics == nil || !s.analytics.Enabled() || event.Meta.TestMode || event.Data.Attributes.TestMode {
		return
	}
	if event.Data.Attributes.BillingReason != "renewal" {
		return
	}
	userID := event.Meta.CustomData.UserID
	if userID == "" || s.users == nil {
		return
	}
	user, err := s.users.GetByID(ctx, userID)
	if err != nil {
		return
	}
	variantID := ""
	if user.VariantID != nil {
		variantID = *user.VariantID
	}
	price := analytics.Price{}
	if a := event.Data.Attributes; a.Currency != "" {
		price = analytics.PriceOf(a.Total-a.Tax, a.Currency)
	}
	s.analytics.Track(userID, analytics.SubscriptionRenewed(s.planFor(variantID, ""), price))
}

// planFor resolves a variant's billing interval from the warm product cache
// (never an API call on the webhook path), then from the variant name.
func (s *SubscriptionService) planFor(variantID, variantName string) analytics.Plan {
	if s.cache != nil && variantID != "" {
		for _, v := range s.cache.CachedVariants() {
			if v.ID == variantID {
				if p := analytics.PlanFromInterval(v.Interval); p != analytics.PlanUnknown {
					return p
				}
				break
			}
		}
	}
	name := strings.ToLower(variantName)
	switch {
	case strings.Contains(name, "year") || strings.Contains(name, "annual"):
		return analytics.PlanYearly
	case strings.Contains(name, "month"):
		return analytics.PlanMonthly
	}
	return analytics.PlanUnknown
}

// webhookUserID returns the event's user, failing when it is missing or not
// (yet) in the database. Writes to an unknown user would match no rows and
// silently drop the event; failing makes LemonSqueezy retry it instead.
// Some events (e.g. the subscription_updated LemonSqueezy sends for a PayPal
// checkout, before subscription_created) carry no custom data; those are
// matched by the customer ID that subscription_created stored.
func (s *SubscriptionService) webhookUserID(ctx context.Context, event *lemonsqueezy.WebhookEvent) (string, error) {
	userID := event.Meta.CustomData.UserID
	if userID == "" {
		customerID := event.Data.Attributes.CustomerID
		if customerID == 0 || s.users == nil {
			return "", errors.New("missing user_id in custom data")
		}
		user, err := s.users.GetByCustomerID(ctx, fmt.Sprintf("%d", customerID))
		if err != nil {
			return "", fmt.Errorf("no user_id in custom data and no user for customer %d: %w", customerID, err)
		}
		if movedOffLemonSqueezy(user.PaymentProvider) {
			return "", errOtherProvider
		}
		return user.ID, nil
	}
	if s.users != nil {
		user, err := s.users.GetByID(ctx, userID)
		if err != nil {
			if errors.Is(err, domain.ErrUserNotFound) &&
				subscriptionEnded(lemonsqueezy.MapLemonSqueezyStatus(event.Data.Attributes.Status)) {
				return "", errDeletedUser
			}
			return "", fmt.Errorf("webhook user %s: %w", userID, err)
		}
		// The user moved to Creem: late events for the old Lemon Squeezy
		// subscription must not touch the Creem state.
		if movedOffLemonSqueezy(user.PaymentProvider) {
			return "", errOtherProvider
		}
	}
	return userID, nil
}

func (s *SubscriptionService) handleSubscriptionCreated(ctx context.Context, event *lemonsqueezy.WebhookEvent) error {
	userID, err := s.webhookUserID(ctx, event)
	if err != nil {
		return err
	}

	var endsAt *time.Time
	var trialEndsAt *time.Time

	if event.Data.Attributes.TrialEndsAt != nil {
		if t, err := time.Parse(time.RFC3339, *event.Data.Attributes.TrialEndsAt); err == nil {
			trialEndsAt = &t
		}
	}

	if event.Data.Attributes.RenewsAt != nil {
		if t, err := time.Parse(time.RFC3339, *event.Data.Attributes.RenewsAt); err == nil {
			endsAt = &t
		}
	}

	status := lemonsqueezy.MapLemonSqueezyStatus(event.Data.Attributes.Status)
	subID := event.Data.ID
	customerID := fmt.Sprintf("%d", event.Data.Attributes.CustomerID)
	variantID := fmt.Sprintf("%d", event.Data.Attributes.VariantID)

	if err := s.entitlements.UpdateSubscription(ctx, userID, &domain.SubscriptionUpdate{
		Status:           status,
		SubscriptionID:   &subID,
		CustomerID:       &customerID,
		VariantID:        &variantID,
		SubscriptionEnds: endsAt,
		CurrentPeriodEnd: endsAt,
		TrialEnds:        trialEndsAt,
		PaymentProvider:  domain.PaymentProviderLemonSqueezy,
	}); err != nil {
		return err
	}

	// Stamp first-conversion timestamp for analytics. Idempotent at the
	// repo layer (only writes when subscribed_at IS NULL) so renewals don't
	// bump it. Failures are non-fatal — analytics gap, not a user-blocker.
	if err := s.entitlements.MarkSubscribedIfFirstTime(ctx, userID, time.Now().UTC()); err != nil {
		log.Warn().Err(err).Str("user_id", userID).
			Msg("failed to stamp first-subscribed timestamp")
	}

	return nil
}

func (s *SubscriptionService) handleSubscriptionUpdated(ctx context.Context, event *lemonsqueezy.WebhookEvent) error {
	userID, err := s.webhookUserID(ctx, event)
	if err != nil {
		return err
	}

	status := lemonsqueezy.MapLemonSqueezyStatus(event.Data.Attributes.Status)

	var endsAt *time.Time
	if event.Data.Attributes.RenewsAt != nil {
		if t, err := time.Parse(time.RFC3339, *event.Data.Attributes.RenewsAt); err == nil {
			endsAt = &t
		}
	} else if event.Data.Attributes.EndsAt != nil {
		if t, err := time.Parse(time.RFC3339, *event.Data.Attributes.EndsAt); err == nil {
			endsAt = &t
		}
	}

	return s.entitlements.UpdateStatus(ctx, userID, status, endsAt, endsAt)
}

func (s *SubscriptionService) handleSubscriptionCancelled(ctx context.Context, event *lemonsqueezy.WebhookEvent) error {
	userID, err := s.webhookUserID(ctx, event)
	if err != nil {
		return err
	}

	var endsAt *time.Time
	if event.Data.Attributes.EndsAt != nil {
		if t, err := time.Parse(time.RFC3339, *event.Data.Attributes.EndsAt); err == nil {
			endsAt = &t
		}
	}

	return s.entitlements.UpdateStatus(ctx, userID, lemonsqueezy.StatusCancelled, endsAt, endsAt)
}

func (s *SubscriptionService) handleSubscriptionResumed(ctx context.Context, event *lemonsqueezy.WebhookEvent) error {
	userID, err := s.webhookUserID(ctx, event)
	if err != nil {
		return err
	}

	var endsAt *time.Time
	if event.Data.Attributes.RenewsAt != nil {
		if t, err := time.Parse(time.RFC3339, *event.Data.Attributes.RenewsAt); err == nil {
			endsAt = &t
		}
	}

	return s.entitlements.UpdateStatus(ctx, userID, lemonsqueezy.StatusActive, endsAt, endsAt)
}

func (s *SubscriptionService) handleSubscriptionExpired(ctx context.Context, event *lemonsqueezy.WebhookEvent) error {
	userID, err := s.webhookUserID(ctx, event)
	if err != nil {
		return err
	}

	return s.entitlements.UpdateStatus(ctx, userID, lemonsqueezy.StatusExpired, nil, nil)
}

func (s *SubscriptionService) handlePaymentFailed(ctx context.Context, event *lemonsqueezy.WebhookEvent) error {
	userID, err := s.webhookUserID(ctx, event)
	if err != nil {
		return err
	}

	return s.entitlements.UpdateStatus(ctx, userID, lemonsqueezy.StatusPastDue, nil, nil)
}

func (s *SubscriptionService) handleOrderCreated(ctx context.Context, event *lemonsqueezy.WebhookEvent) error {
	userID, err := s.webhookUserID(ctx, event)
	if err != nil {
		return err
	}

	variantID := event.Data.Attributes.VariantID
	if variantID == 0 {
		return nil // No variant ID, likely subscription checkout
	}

	// Fetch variant details
	variant, err := s.client.GetVariantByID(variantID)
	if err != nil {
		return fmt.Errorf("failed to fetch variant %d: %w", variantID, err)
	}

	// Subscription variants are handled via subscription_* webhooks
	if variant.IsSubscription {
		return nil
	}

	// Grant lifetime access for one-time purchases
	if err := s.entitlements.GrantFoundingMember(ctx, userID); err != nil {
		return fmt.Errorf("failed to grant founding member access: %w", err)
	}

	// Mark as lifetime
	return s.entitlements.UpdateStatus(ctx, userID, lemonsqueezy.StatusLifetime, nil, nil)
}

// movedOffLemonSqueezy reports whether a user's subscription now lives at
// another provider.
func movedOffLemonSqueezy(provider string) bool {
	return provider != "" && provider != domain.PaymentProviderLemonSqueezy
}

// pickCheckoutProvider resolves BILLING_CHECKOUT_PROVIDER, falling back to
// Creem when configured, then Lemon Squeezy.
func pickCheckoutProvider(cfg *config.Config, managed map[string]external.SubscriptionManager) string {
	if cfg != nil {
		want := strings.ToLower(strings.TrimSpace(cfg.Billing.CheckoutProvider))
		if want == domain.PaymentProviderLemonSqueezy {
			return want
		}
		// Google Play purchases only start in the Android app.
		if _, ok := managed[want]; ok && want != domain.PaymentProviderGooglePlay {
			return want
		}
		if want != "" {
			log.Warn().Str("provider", want).Msg("BILLING_CHECKOUT_PROVIDER is not configured; falling back")
		}
	}
	for _, p := range []string{domain.PaymentProviderCreem} {
		if _, ok := managed[p]; ok {
			return p
		}
	}
	return domain.PaymentProviderLemonSqueezy
}
