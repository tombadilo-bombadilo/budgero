package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"budgero-server/internal/adapter/driven/paddle"
	"budgero-server/internal/domain"
	"budgero-server/internal/domain/analytics"
	"budgero-server/internal/port/driven/external"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// Lemon Squeezy stops processing payments on 2027-03-31. Until every
// subscription has moved, both providers run side by side: users.payment_provider
// routes each user's subscription calls, and new checkouts go to Paddle once
// it is configured.

var errPaddleNotConfigured = errors.New("paddle is not configured")

// errOtherProvider marks a webhook for a user whose current subscription
// lives at another provider (e.g. a late Lemon Squeezy event for a user who
// moved to Paddle). Such events are acknowledged and ignored.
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

// CheckoutProvider is the provider new checkouts go to.
func (s *SubscriptionService) CheckoutProvider() string {
	if s.paddle != nil {
		return domain.PaymentProviderPaddle
	}
	return domain.PaymentProviderLemonSqueezy
}

// PaddleEnabled reports whether Paddle is configured.
func (s *SubscriptionService) PaddleEnabled() bool { return s.paddle != nil }

// providerFor returns the provider that owns the user's subscription.
// Users without a provider (all pre-Paddle rows) are Lemon Squeezy.
func (s *SubscriptionService) providerFor(user *domain.User) (external.PaymentProvider, error) {
	if !s.subscriptionsEnabled {
		return nil, errors.New("subscriptions are not enabled")
	}
	if user.SubscriptionID == nil || *user.SubscriptionID == "" {
		return nil, errors.New("no subscription")
	}
	if user.PaymentProvider == domain.PaymentProviderPaddle {
		if s.paddle == nil {
			return nil, errPaddleNotConfigured
		}
		return s.paddle, nil
	}
	return s.ls, nil
}

// PlansProvider is the provider whose plans a user is offered: the provider
// of a live subscription (plan changes stay with it), else the checkout one.
func (s *SubscriptionService) PlansProvider(user *domain.User) string {
	if user != nil && user.SubscriptionID != nil && *user.SubscriptionID != "" {
		switch user.EffectiveSubscriptionStatus() {
		case domain.SubscriptionActive, domain.SubscriptionCancelled, domain.SubscriptionPastDue, domain.SubscriptionPaused:
			if user.PaymentProvider == domain.PaymentProviderPaddle {
				return domain.PaymentProviderPaddle
			}
			return domain.PaymentProviderLemonSqueezy
		}
	}
	return s.CheckoutProvider()
}

func (s *SubscriptionService) paddlePortalURL(ctx context.Context, user *domain.User) (string, error) {
	if s.paddle == nil {
		return "", errPaddleNotConfigured
	}
	client := s.paddle.Client()
	subID := ""
	if user.SubscriptionID != nil {
		subID = *user.SubscriptionID
	}
	if user.CustomerID != nil && *user.CustomerID != "" {
		return client.CreatePortalURL(ctx, *user.CustomerID, subID)
	}
	if subID != "" {
		sub, err := client.GetSubscription(ctx, subID)
		if err != nil {
			return "", err
		}
		return client.CreatePortalURL(ctx, sub.CustomerID, sub.ID)
	}
	return "", errors.New("no subscription or customer ID available")
}

// applyPaddleSubscription writes a Paddle subscription onto the user row.
// keepTrialEnds is the user's current trial_ends_at, kept when Paddle has no
// trial of its own (Budgero trials are app-side).
func (s *SubscriptionService) applyPaddleSubscription(ctx context.Context, userID string, sub *paddle.Subscription, keepTrialEnds *time.Time) error {
	state := paddle.MapState(sub)
	trialEnds := state.TrialEndsAt
	if trialEnds == nil {
		trialEnds = keepTrialEnds
	}
	subID, customerID, priceID := sub.ID, sub.CustomerID, sub.PriceID()
	return s.entitlements.UpdateSubscription(ctx, userID, &domain.SubscriptionUpdate{
		Status:           state.Status,
		SubscriptionID:   &subID,
		CustomerID:       &customerID,
		VariantID:        &priceID,
		SubscriptionEnds: state.EndsAt,
		CurrentPeriodEnd: state.CurrentPeriodEnd,
		TrialEnds:        trialEnds,
		PaymentProvider:  domain.PaymentProviderPaddle,
	})
}

// PaddleCancel schedules a cancel at period end and stores the new state.
func (s *SubscriptionService) PaddleCancel(ctx context.Context, user *domain.User) error {
	if s.paddle == nil {
		return errPaddleNotConfigured
	}
	sub, err := s.paddle.Client().CancelSubscription(ctx, *user.SubscriptionID)
	if err != nil {
		return err
	}
	return s.applyPaddleSubscription(ctx, user.ID, sub, user.TrialEndsAt)
}

// PaddleResume removes a scheduled cancel and stores the new state.
func (s *SubscriptionService) PaddleResume(ctx context.Context, user *domain.User) error {
	if s.paddle == nil {
		return errPaddleNotConfigured
	}
	sub, err := s.paddle.Client().ResumeSubscription(ctx, *user.SubscriptionID)
	if err != nil {
		return err
	}
	return s.applyPaddleSubscription(ctx, user.ID, sub, user.TrialEndsAt)
}

// PaddleUpdatePlan switches price and stores the new state.
func (s *SubscriptionService) PaddleUpdatePlan(ctx context.Context, user *domain.User, priceID string) error {
	if s.paddle == nil {
		return errPaddleNotConfigured
	}
	sub, err := s.paddle.Client().UpdateSubscriptionPlan(ctx, *user.SubscriptionID, priceID)
	if err != nil {
		return err
	}
	return s.applyPaddleSubscription(ctx, user.ID, sub, user.TrialEndsAt)
}

// SyncPaddleUser refreshes one Paddle user's row from the API.
func (s *SubscriptionService) SyncPaddleUser(ctx context.Context, userID, subscriptionID string) error {
	if s.paddle == nil {
		return errPaddleNotConfigured
	}
	user, err := s.users.GetByID(ctx, userID)
	if err != nil {
		return err
	}
	sub, err := s.paddle.Client().GetSubscription(ctx, subscriptionID)
	if err != nil {
		return err
	}
	return s.applyPaddleSubscription(ctx, userID, sub, user.TrialEndsAt)
}

// HandlePaddleWebhook processes Paddle notifications.
//
// Same delivery contract as the Lemon Squeezy webhook: processing failures
// return 500 so Paddle retries, ignored events return 200. Paddle does not
// guarantee order, so subscription events re-read the subscription from the
// API and write its current state; a late or repeated event writes the same
// absolute state.
func (s *SubscriptionService) HandlePaddleWebhook(c echo.Context) error {
	if !s.subscriptionsEnabled || s.paddle == nil {
		return echo.NewHTTPError(http.StatusNotFound, "paddle is not enabled")
	}

	body, err := readLimitedBody(c, maxWebhookBodyBytes, "webhook body too large", "Failed to read request body")
	if err != nil {
		return err
	}
	signature := c.Request().Header.Get("Paddle-Signature")
	if signature == "" {
		log.Warn().Msg("Paddle webhook: missing signature")
		return echo.NewHTTPError(http.StatusUnauthorized, "Missing signature")
	}
	if !s.paddle.VerifyWebhookSignature(body, signature) {
		log.Warn().Msg("Paddle webhook: invalid signature")
		return echo.NewHTTPError(http.StatusUnauthorized, "Invalid signature")
	}

	var event paddle.Event
	if err = json.Unmarshal(body, &event); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid event format")
	}

	ctx := c.Request().Context()
	switch {
	case strings.HasPrefix(event.EventType, "subscription."):
		err = s.handlePaddleSubscriptionEvent(ctx, &event)
	case event.EventType == "transaction.completed":
		s.trackPaddleRenewal(ctx, &event)
	default:
		log.Info().Str("event", event.EventType).Msg("Paddle webhook: unhandled event type")
	}

	if errors.Is(err, errOtherProvider) {
		log.Info().Str("event", event.EventType).Str("event_id", event.EventID).Msg("Paddle webhook: subscription superseded, ignored")
		err = nil
	}
	if err != nil {
		log.Error().Err(err).Str("event", event.EventType).Str("event_id", event.EventID).
			Msg("Paddle webhook: processing failed; returning 500 so Paddle retries")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to process webhook event")
	}
	return c.JSON(http.StatusOK, map[string]bool{"success": true})
}

func (s *SubscriptionService) handlePaddleSubscriptionEvent(ctx context.Context, event *paddle.Event) error {
	var sub paddle.Subscription
	if err := json.Unmarshal(event.Data, &sub); err != nil {
		return fmt.Errorf("decode subscription: %w", err)
	}
	if sub.ID == "" {
		return errors.New("subscription event without id")
	}

	user, err := s.paddleWebhookUser(ctx, &sub)
	if err != nil {
		return err
	}

	// Payload order isn't guaranteed: write the subscription as it is now.
	current := &sub
	if fresh, ferr := s.paddle.Client().GetSubscription(ctx, sub.ID); ferr == nil {
		current = fresh
	} else {
		log.Warn().Err(ferr).Str("subscription_id", sub.ID).Msg("Paddle webhook: re-read failed, using payload")
	}
	state := paddle.MapState(current)

	// A user's earlier (ended) subscription must not overwrite a live one.
	if user.SubscriptionID != nil && *user.SubscriptionID != "" && *user.SubscriptionID != current.ID {
		switch state.Status {
		case domain.SubscriptionExpired, domain.SubscriptionInactive, domain.SubscriptionPaused:
			switch user.EffectiveSubscriptionStatus() {
			case domain.SubscriptionActive, domain.SubscriptionCancelled, domain.SubscriptionPastDue:
				return errOtherProvider
			}
		}
	}

	log.Info().
		Str("event", event.EventType).
		Str("user_id", user.ID).
		Str("subscription_id", current.ID).
		Str("status", state.Status).
		Msg("Paddle webhook: applying subscription")

	prevStatus := user.SubscriptionStatus
	sameSub := user.SubscriptionID != nil && *user.SubscriptionID == current.ID
	if err := s.applyPaddleSubscription(ctx, user.ID, current, user.TrialEndsAt); err != nil {
		return err
	}

	if state.Status == domain.SubscriptionActive || state.Status == domain.SubscriptionTrialing {
		if err := s.entitlements.MarkSubscribedIfFirstTime(ctx, user.ID, time.Now().UTC()); err != nil {
			log.Warn().Err(err).Str("user_id", user.ID).Msg("failed to stamp first-subscribed timestamp")
		}
	}

	if s.analytics != nil && s.analytics.Enabled() && !s.paddle.Client().IsSandbox() {
		plan := analytics.PlanFromInterval(current.BillingCycle.Interval)
		switch {
		case event.EventType == "subscription.created":
			s.analytics.Track(user.ID, analytics.SubscriptionStarted(plan))
		case state.Status == domain.SubscriptionCancelled && (!sameSub || prevStatus != domain.SubscriptionCancelled):
			s.analytics.Track(user.ID, analytics.SubscriptionCanceled(plan))
		}
	}
	return nil
}

// paddleWebhookUser finds the event's user by custom_data.user_id, falling
// back to the stored Paddle customer ID. Unknown users fail the event so
// Paddle retries it (e.g. a webhook racing the user's creation).
func (s *SubscriptionService) paddleWebhookUser(ctx context.Context, sub *paddle.Subscription) (*domain.User, error) {
	if userID := sub.UserID(); userID != "" {
		user, err := s.users.GetByID(ctx, userID)
		if err != nil {
			return nil, fmt.Errorf("webhook user %s: %w", userID, err)
		}
		return user, nil
	}
	if sub.CustomerID == "" {
		return nil, errors.New("no user_id in custom data and no customer id")
	}
	user, err := s.users.GetByCustomerID(ctx, sub.CustomerID)
	if err != nil {
		return nil, fmt.Errorf("no user_id in custom data and no user for customer %s: %w", sub.CustomerID, err)
	}
	return user, nil
}

// trackPaddleRenewal records subscription_renewed for renewal payments.
// Analytics-only: never fails the webhook.
func (s *SubscriptionService) trackPaddleRenewal(ctx context.Context, event *paddle.Event) {
	if s.analytics == nil || !s.analytics.Enabled() || s.paddle.Client().IsSandbox() {
		return
	}
	var txn paddle.Transaction
	if err := json.Unmarshal(event.Data, &txn); err != nil || txn.Origin != "subscription_recurring" {
		return
	}
	userID := ""
	if txn.CustomData != nil {
		userID = txn.CustomData.UserID
	}
	if userID == "" && txn.CustomerID != "" {
		if u, err := s.users.GetByCustomerID(ctx, txn.CustomerID); err == nil {
			userID = u.ID
		}
	}
	if userID == "" {
		return
	}
	plan := analytics.PlanUnknown
	if len(txn.Items) > 0 && txn.Items[0].Price.BillingCycle != nil {
		plan = analytics.PlanFromInterval(txn.Items[0].Price.BillingCycle.Interval)
	}
	s.analytics.Track(userID, analytics.SubscriptionRenewed(plan))
}
