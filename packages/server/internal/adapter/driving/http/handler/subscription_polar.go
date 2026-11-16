package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"budgero-server/internal/adapter/driven/polar"
	"budgero-server/internal/domain/analytics"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// PolarWebhookEvents are the events the Polar webhook endpoint subscribes to.
var PolarWebhookEvents = []string{
	"subscription.created",
	"subscription.active",
	"subscription.updated",
	"subscription.canceled",
	"subscription.uncanceled",
	"subscription.revoked",
	"subscription.past_due",
	"subscription.cycled",
	"subscription.paused",
	"subscription.resumed",
}

// HandlePolarWebhook processes Polar webhook deliveries (Standard Webhooks).
//
// Same contract as the other providers: failures return 500 so Polar
// retries, ignored events return 200, and subscription events write the
// subscription's current state.
func (s *SubscriptionService) HandlePolarWebhook(c echo.Context) error {
	if !s.subscriptionsEnabled || s.polar == nil {
		return echo.NewHTTPError(http.StatusNotFound, "polar is not enabled")
	}

	body, err := readLimitedBody(c, maxWebhookBodyBytes, "webhook body too large", "Failed to read request body")
	if err != nil {
		return err
	}
	h := c.Request().Header
	if !s.polar.Client().VerifyWebhook(body, h.Get("webhook-id"), h.Get("webhook-timestamp"), h.Get("webhook-signature")) {
		log.Warn().Msg("Polar webhook: missing or invalid signature")
		return echo.NewHTTPError(http.StatusUnauthorized, "Invalid signature")
	}

	var event polar.Event
	if err = json.Unmarshal(body, &event); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid event format")
	}

	ctx := c.Request().Context()
	if strings.HasPrefix(event.Type, "subscription.") {
		var sub polar.Subscription
		if err = json.Unmarshal(event.Data, &sub); err != nil {
			err = fmt.Errorf("decode subscription: %w", err)
		} else {
			snap := polar.SnapshotOf(&sub)
			err = s.applyWebhookSubscription(ctx, s.polar, snap, event.Type == "subscription.created" || event.Type == "subscription.active")
			if err == nil && event.Type == "subscription.cycled" &&
				s.analytics != nil && s.analytics.Enabled() && !s.polar.IsSandbox() && snap.UserID != "" {
				s.analytics.Track(snap.UserID, analytics.SubscriptionRenewed(analytics.PlanFromInterval(snap.Interval)))
			}
		}
	} else {
		log.Info().Str("event", event.Type).Msg("Polar webhook: unhandled event type")
	}

	return webhookResult(c, err, "Polar", event.Type, h.Get("webhook-id"))
}
