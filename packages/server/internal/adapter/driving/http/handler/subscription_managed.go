package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"budgero-server/internal/domain"
	"budgero-server/internal/domain/analytics"
	"budgero-server/internal/port/driven/external"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// Lemon Squeezy stops processing payments on 2027-03-31. Until every
// subscription has moved, providers run side by side: users.payment_provider
// routes each user's subscription calls, and new checkouts go to the checkout
// provider (BILLING_CHECKOUT_PROVIDER, else Creem when configured, else
// Lemon Squeezy).
//
// Creem and Google Play are "managed" providers (external.SubscriptionManager):
// after every action and webhook Budgero re-reads the subscription and writes
// its current state to the users row.

var errProviderNotConfigured = errors.New("payment provider is not configured")

// errOtherProvider marks a webhook for a user whose current subscription is
// another one (e.g. a late Lemon Squeezy event for a user who moved, or an
// ended subscription racing a live one). Such events are acknowledged and ignored.
var errOtherProvider = errors.New("user's subscription is at another provider")

// variantCache keeps a provider's plan list for a few minutes.
type variantCache struct {
	mu       sync.Mutex
	variants []external.Variant
	fetched  time.Time
}

const variantCacheTTL = 5 * time.Minute

func (c *variantCache) get(fetch func() ([]external.Variant, error)) ([]external.Variant, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.variants != nil && time.Since(c.fetched) < variantCacheTTL {
		return c.variants, nil
	}
	v, err := fetch()
	if err != nil {
		if c.variants != nil {
			return c.variants, nil // stale beats nothing
		}
		return nil, err
	}
	c.variants, c.fetched = v, time.Now()
	return v, nil
}

// manager returns the managed provider by name, or nil.
func (s *SubscriptionService) manager(provider string) external.SubscriptionManager {
	return s.managed[provider]
}

// CheckoutProvider is the provider new checkouts go to.
func (s *SubscriptionService) CheckoutProvider() string {
	return s.checkoutProvider
}

// providerFor returns the provider that owns the user's subscription.
// Users without a provider (all pre-Creem rows) are Lemon Squeezy.
func (s *SubscriptionService) providerFor(user *domain.User) (external.PaymentProvider, error) {
	if !s.subscriptionsEnabled {
		return nil, errors.New("subscriptions are not enabled")
	}
	if user.SubscriptionID == nil || *user.SubscriptionID == "" {
		return nil, errors.New("no subscription")
	}
	switch user.PaymentProvider {
	case "", domain.PaymentProviderLemonSqueezy:
		return s.ls, nil
	}
	if m := s.manager(user.PaymentProvider); m != nil {
		return m, nil
	}
	return nil, errProviderNotConfigured
}

// PlansProvider is the provider whose plans a user is offered: the provider
// of a live subscription (plan changes stay with it), else the checkout one.
func (s *SubscriptionService) PlansProvider(user *domain.User) string {
	if user != nil && user.SubscriptionID != nil && *user.SubscriptionID != "" {
		switch user.EffectiveSubscriptionStatus() {
		case domain.SubscriptionActive, domain.SubscriptionCancelled, domain.SubscriptionPastDue, domain.SubscriptionPaused:
			return providerOrLS(user.PaymentProvider)
		}
	}
	return s.CheckoutProvider()
}

// managedPortalURL returns a portal link from the user's managed provider.
func (s *SubscriptionService) managedPortalURL(ctx context.Context, m external.SubscriptionManager, user *domain.User) (string, error) {
	customerID, subID := "", ""
	if user.CustomerID != nil {
		customerID = *user.CustomerID
	}
	if user.SubscriptionID != nil {
		subID = *user.SubscriptionID
	}
	if customerID == "" && subID == "" {
		return "", errors.New("no subscription or customer ID available")
	}
	return m.PortalURL(ctx, customerID, subID)
}

// applySnapshot writes a managed provider's subscription onto the user row.
// keepTrialEnds is the user's current trial_ends_at, kept when the provider
// has no trial of its own (Budgero trials are app-side).
func (s *SubscriptionService) applySnapshot(ctx context.Context, userID, provider string, snap *external.SubscriptionSnapshot, keepTrialEnds *time.Time) error {
	trialEnds := snap.TrialEndsAt
	if trialEnds == nil {
		trialEnds = keepTrialEnds
	}
	subID, customerID, variantID := snap.ID, snap.CustomerID, snap.VariantID
	return s.entitlements.UpdateSubscription(ctx, userID, &domain.SubscriptionUpdate{
		Status:           snap.Status,
		SubscriptionID:   &subID,
		CustomerID:       &customerID,
		VariantID:        &variantID,
		SubscriptionEnds: snap.EndsAt,
		CurrentPeriodEnd: snap.CurrentPeriodEnd,
		TrialEnds:        trialEnds,
		PaymentProvider:  provider,
	})
}

// IsManaged reports whether the user's subscription is at a managed provider.
func (s *SubscriptionService) IsManaged(user *domain.User) bool {
	return s.manager(user.PaymentProvider) != nil
}

// ManagedCancel schedules a cancel at period end and stores the new state.
func (s *SubscriptionService) ManagedCancel(ctx context.Context, user *domain.User) error {
	m := s.manager(user.PaymentProvider)
	if m == nil {
		return errProviderNotConfigured
	}
	snap, err := m.ScheduleCancel(ctx, *user.SubscriptionID)
	if err != nil {
		return err
	}
	return s.applySnapshot(ctx, user.ID, m.Name(), snap, user.TrialEndsAt)
}

// ManagedResume removes a scheduled cancel and stores the new state.
func (s *SubscriptionService) ManagedResume(ctx context.Context, user *domain.User) error {
	m := s.manager(user.PaymentProvider)
	if m == nil {
		return errProviderNotConfigured
	}
	snap, err := m.Resume(ctx, *user.SubscriptionID)
	if err != nil {
		return err
	}
	return s.applySnapshot(ctx, user.ID, m.Name(), snap, user.TrialEndsAt)
}

// ManagedChangePlan switches plan and stores the new state.
func (s *SubscriptionService) ManagedChangePlan(ctx context.Context, user *domain.User, variantID string) error {
	m := s.manager(user.PaymentProvider)
	if m == nil {
		return errProviderNotConfigured
	}
	snap, err := m.ChangePlan(ctx, *user.SubscriptionID, variantID)
	if err != nil {
		return err
	}
	return s.applySnapshot(ctx, user.ID, m.Name(), snap, user.TrialEndsAt)
}

// SyncManagedUser refreshes one user's row from their managed provider.
func (s *SubscriptionService) SyncManagedUser(ctx context.Context, userID, provider, subscriptionID string) error {
	m := s.manager(provider)
	if m == nil {
		return errProviderNotConfigured
	}
	user, err := s.users.GetByID(ctx, userID)
	if err != nil {
		return err
	}
	if provider == domain.PaymentProviderGooglePlay {
		return s.syncGooglePlayUser(ctx, user, subscriptionID)
	}
	snap, err := m.Snapshot(ctx, subscriptionID)
	if err != nil {
		return err
	}
	return s.applySnapshot(ctx, userID, provider, snap, user.TrialEndsAt)
}

// errDeletedUser marks an event about an ended subscription whose user is gone.
// Nothing is left to update, so the event is acknowledged instead of retried.
var errDeletedUser = errors.New("ended subscription of a deleted user")

// subscriptionEnded reports whether the subscription will not be charged again.
func subscriptionEnded(status string) bool {
	return status == domain.SubscriptionCancelled || status == domain.SubscriptionExpired
}

// CancelForDeletedUser stops future charges for a user whose account is about
// to be purged. It returns nil once the provider will not charge again, so the
// caller can drop the subscription ID. The paid period just runs out.
func (s *SubscriptionService) CancelForDeletedUser(ctx context.Context, user *domain.User) error {
	if !s.subscriptionsEnabled || user.SubscriptionID == nil || *user.SubscriptionID == "" ||
		!chargeableSubscriptionStatuses[domain.NormalizeSubscriptionStatus(user.SubscriptionStatus)] {
		return nil
	}
	p, err := s.providerFor(user)
	if err != nil {
		return err
	}
	cancelErr := p.CancelSubscription(*user.SubscriptionID)
	if cancelErr == nil {
		log.Info().Str("user_id", user.ID).Str("provider", p.Name()).Str("subscription_id", *user.SubscriptionID).
			Msg("Cancelled the subscription of a deleted user")
		return nil
	}
	// Our status can be behind: a subscription that already ended refuses the cancel.
	if sub, err := p.GetSubscription(*user.SubscriptionID); err == nil && subscriptionEnded(sub.Status) {
		return nil
	}
	return cancelErr
}

// webhookUser finds a managed-provider event's user by the checkout's user
// ID, falling back to the stored customer ID. Unknown users fail the event
// so the provider retries it (e.g. a webhook racing the user's creation).
func (s *SubscriptionService) webhookUser(ctx context.Context, userID, customerID string) (*domain.User, error) {
	if userID != "" {
		user, err := s.users.GetByID(ctx, userID)
		if err != nil {
			return nil, fmt.Errorf("webhook user %s: %w", userID, err)
		}
		return user, nil
	}
	if customerID == "" {
		return nil, errors.New("no user id in event metadata and no customer id")
	}
	user, err := s.users.GetByCustomerID(ctx, customerID)
	if err != nil {
		return nil, fmt.Errorf("no user id in event metadata and no user for customer %s: %w", customerID, err)
	}
	return user, nil
}

// applyWebhookSubscription is the shared webhook path for managed providers.
// payload is the subscription as the event carried it; the provider is asked
// for its current state, because Creem does not guarantee event
// order. mayStart is false for events that cannot start a subscription (for
// analytics).
func (s *SubscriptionService) applyWebhookSubscription(ctx context.Context, m external.SubscriptionManager, payload *external.SubscriptionSnapshot, mayStart bool) error {
	if payload.ID == "" {
		return errors.New("subscription event without id")
	}
	current := payload
	if fresh, err := m.Snapshot(ctx, payload.ID); err == nil {
		// The payload's metadata is authoritative for the user when the
		// re-read lacks it.
		if fresh.UserID == "" {
			fresh.UserID = payload.UserID
		}
		if fresh.Interval == "" {
			fresh.Interval = payload.Interval
		}
		if fresh.LastPayment == nil {
			fresh.LastPayment = payload.LastPayment
		}
		current = fresh
	} else {
		log.Warn().Err(err).Str("provider", m.Name()).Str("subscription_id", payload.ID).Msg("Webhook: re-read failed, using payload")
	}

	return s.applySubscription(ctx, m, current, mayStart)
}

// applySubscription stores a managed provider's current subscription state on
// its user and records the analytics. mayStart is false when the event cannot
// be a new subscription (a Google Play plan change).
func (s *SubscriptionService) applySubscription(ctx context.Context, m external.SubscriptionManager, current *external.SubscriptionSnapshot, mayStart bool) error {
	user, err := s.webhookUser(ctx, current.UserID, current.CustomerID)
	if err != nil {
		if errors.Is(err, domain.ErrUserNotFound) && subscriptionEnded(current.Status) {
			return errDeletedUser
		}
		return err
	}

	// A user's earlier (ended) subscription must not overwrite a live one.
	if user.SubscriptionID != nil && *user.SubscriptionID != "" && *user.SubscriptionID != current.ID {
		switch current.Status {
		case domain.SubscriptionExpired, domain.SubscriptionInactive, domain.SubscriptionPaused:
			switch user.EffectiveSubscriptionStatus() {
			case domain.SubscriptionActive, domain.SubscriptionCancelled, domain.SubscriptionPastDue:
				return errOtherProvider
			}
		}
	}

	log.Info().
		Str("provider", m.Name()).
		Str("user_id", user.ID).
		Str("subscription_id", current.ID).
		Str("status", current.Status).
		Msg("Webhook: applying subscription")

	prevStatus := user.SubscriptionStatus
	sameSub := user.SubscriptionID != nil && *user.SubscriptionID == current.ID
	if err := s.applySnapshot(ctx, user.ID, m.Name(), current, user.TrialEndsAt); err != nil {
		return err
	}

	if current.Status == domain.SubscriptionActive || current.Status == domain.SubscriptionTrialing {
		if err := s.entitlements.MarkSubscribedIfFirstTime(ctx, user.ID, time.Now().UTC()); err != nil {
			log.Warn().Err(err).Str("user_id", user.ID).Msg("failed to stamp first-subscribed timestamp")
		}
	}

	if s.analytics != nil && s.analytics.Enabled() && !m.IsSandbox() && !current.Test {
		plan := analytics.PlanFromInterval(current.Interval)
		live := current.Status == domain.SubscriptionActive || current.Status == domain.SubscriptionTrialing
		switch {
		case mayStart && live:
			if err := s.trackStart(ctx, m.Name(), user.ID, current, plan); err != nil {
				// The state is stored; the provider's retry re-applies it
				// (idempotent) and sends the start.
				return err
			}
		case current.Status == domain.SubscriptionCancelled && (!sameSub || prevStatus != domain.SubscriptionCancelled):
			s.analytics.Track(user.ID, analytics.SubscriptionCanceled(plan))
		}
	}
	return nil
}

// trackStart sends subscription_started the first time a subscription is
// seen live. Providers send several events per checkout in any order (Creem:
// checkout.completed, subscription.active, subscription.paid) and retry them,
// so the stored claim (subscription_starts), not the event type or the
// user's previous state, decides.
func (s *SubscriptionService) trackStart(ctx context.Context, provider, userID string, snap *external.SubscriptionSnapshot, plan analytics.Plan) error {
	first, err := s.entitlements.ClaimSubscriptionStart(ctx, provider, snap.ID, time.Now().UTC())
	if err != nil {
		return fmt.Errorf("claim subscription start: %w", err)
	}
	if first {
		s.analytics.Track(userID, analytics.SubscriptionStarted(plan, priceOf(snap.LastPayment)))
	}
	return nil
}

// priceOf converts a provider payment to an analytics price (zero when unknown).
func priceOf(p *external.PaymentAmount) analytics.Price {
	if p == nil {
		return analytics.Price{}
	}
	return analytics.PriceOf(p.NetCents, p.Currency)
}

// webhookResult acknowledges a processed (or deliberately ignored) event and
// turns processing failures into 500 so the provider retries.
func webhookResult(c echo.Context, err error, provider, eventType, eventID string) error {
	if errors.Is(err, errOtherProvider) {
		log.Info().Str("provider", provider).Str("event", eventType).Str("event_id", eventID).Msg("Webhook: subscription superseded, ignored")
		err = nil
	}
	if errors.Is(err, errDeletedUser) {
		log.Info().Str("provider", provider).Str("event", eventType).Str("event_id", eventID).Msg("Webhook: ended subscription of a deleted user, ignored")
		err = nil
	}
	if err != nil {
		log.Error().Err(err).Str("provider", provider).Str("event", eventType).Str("event_id", eventID).
			Msg("Webhook: processing failed; returning 500 so the provider retries")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to process webhook event")
	}
	return c.JSON(http.StatusOK, map[string]bool{"success": true})
}
