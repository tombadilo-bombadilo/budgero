package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"budgero-server/internal/adapter/driven/creem"
	"budgero-server/internal/domain/analytics"
	"budgero-server/internal/port/driven/external"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// CreemWebhookEvents are the events the Creem webhook endpoint subscribes to.
var CreemWebhookEvents = []string{
	"checkout.completed",
	"subscription.active",
	"subscription.paid",
	"subscription.trialing",
	"subscription.scheduled_cancel",
	"subscription.canceled",
	"subscription.past_due",
	"subscription.expired",
	"subscription.paused",
	"subscription.update",
}

// HandleCreemWebhook processes Creem webhook deliveries.
//
// Same contract as the other providers: failures return 500 so Creem retries
// (30 s, 1 m, 5 m, 1 h), ignored events return 200, and subscription events
// write the subscription's current state.
func (s *SubscriptionService) HandleCreemWebhook(c echo.Context) error {
	if !s.subscriptionsEnabled || s.creem == nil {
		return echo.NewHTTPError(http.StatusNotFound, "creem is not enabled")
	}

	body, err := readLimitedBody(c, maxWebhookBodyBytes, "webhook body too large", "Failed to read request body")
	if err != nil {
		return err
	}
	signature := c.Request().Header.Get("creem-signature")
	if signature == "" {
		log.Warn().Msg("Creem webhook: missing signature")
		return echo.NewHTTPError(http.StatusUnauthorized, "Missing signature")
	}
	if !s.creem.VerifyWebhookSignature(body, signature) {
		log.Warn().Msg("Creem webhook: invalid signature")
		return echo.NewHTTPError(http.StatusUnauthorized, "Invalid signature")
	}

	var event creem.Event
	if err = json.Unmarshal(body, &event); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid event format")
	}

	// Event type and ID only: the payload holds personal data.
	log.Info().Str("provider", "creem").Str("event", event.EventType).Str("event_id", event.ID).Msg("Webhook: received")

	ctx := c.Request().Context()
	switch {
	case event.EventType == "checkout.completed":
		var co creem.Checkout
		if err = json.Unmarshal(event.Object, &co); err != nil {
			err = fmt.Errorf("decode checkout: %w", err)
			break
		}
		subID := co.SubscriptionID()
		if subID == "" {
			log.Info().Str("checkout_id", co.ID).Msg("Creem webhook: checkout without subscription, ignored")
			break
		}
		err = s.applyWebhookSubscription(ctx, s.creem, &external.SubscriptionSnapshot{
			ID: subID, UserID: co.UserID(), CustomerID: co.Customer.ID,
		}, true)
	case strings.HasPrefix(event.EventType, "subscription."):
		var sub creem.Subscription
		if err = json.Unmarshal(event.Object, &sub); err != nil {
			err = fmt.Errorf("decode subscription: %w", err)
			break
		}
		snap := creem.SnapshotOf(&sub)
		// Any event can be the first one to show a new subscription live:
		// Creem may deliver subscription.paid before subscription.active.
		err = s.applyWebhookSubscription(ctx, s.creem, snap, true)
		if err == nil && event.EventType == "subscription.paid" {
			s.trackCreemRenewal(&sub, snap)
		}
	default:
		log.Info().Str("event", event.EventType).Msg("Creem webhook: unhandled event type")
	}

	return webhookResult(c, err, "Creem", event.EventType, event.ID)
}

// trackCreemRenewal records subscription_renewed for a paid renewal (not the
// first payment). Analytics-only.
func (s *SubscriptionService) trackCreemRenewal(sub *creem.Subscription, snap *external.SubscriptionSnapshot) {
	if s.analytics == nil || !s.analytics.Enabled() || s.creem.IsSandbox() || snap.UserID == "" {
		return
	}
	// The first payment lands within the subscription's first period.
	if sub.CurrentPeriodStartDate == nil || !sub.CurrentPeriodStartDate.After(sub.CreatedAt.Add(time.Hour)) {
		return
	}
	s.analytics.Track(snap.UserID, analytics.SubscriptionRenewed(analytics.PlanFromInterval(snap.Interval), priceOf(snap.LastPayment)))
}
