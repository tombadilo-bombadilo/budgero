package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"budgero-server/internal/adapter/driven/paddle"
	"budgero-server/internal/domain/analytics"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// HandlePaddleWebhook processes Paddle notifications.
//
// Same delivery contract as the Lemon Squeezy webhook: processing failures
// return 500 so Paddle retries, ignored events return 200. Subscription events
// write the subscription's current state (applyWebhookSubscription).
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
		var sub paddle.Subscription
		if err = json.Unmarshal(event.Data, &sub); err != nil {
			err = fmt.Errorf("decode subscription: %w", err)
			break
		}
		err = s.applyWebhookSubscription(ctx, s.paddle, paddle.SnapshotOf(&sub), event.EventType == "subscription.created")
	case event.EventType == "transaction.completed":
		s.trackPaddleRenewal(ctx, &event)
	default:
		log.Info().Str("event", event.EventType).Msg("Paddle webhook: unhandled event type")
	}

	return webhookResult(c, err, "Paddle", event.EventType, event.EventID)
}

// webhookResult acknowledges a processed (or deliberately ignored) event and
// turns processing failures into 500 so the provider retries.
func webhookResult(c echo.Context, err error, provider, eventType, eventID string) error {
	if errors.Is(err, errOtherProvider) {
		log.Info().Str("provider", provider).Str("event", eventType).Str("event_id", eventID).Msg("Webhook: subscription superseded, ignored")
		err = nil
	}
	if err != nil {
		log.Error().Err(err).Str("provider", provider).Str("event", eventType).Str("event_id", eventID).
			Msg("Webhook: processing failed; returning 500 so the provider retries")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to process webhook event")
	}
	return c.JSON(http.StatusOK, map[string]bool{"success": true})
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
