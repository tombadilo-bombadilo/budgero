package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"budgero-server/internal/adapter/driven/google"
	"budgero-server/internal/adapter/driven/googleplay"
	"budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/config"
	"budgero-server/internal/domain"
	"budgero-server/internal/domain/analytics"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// Subscriptions bought in the Android app. The app sets the Budgero user ID on
// the purchase, so Google's own record says whose it is. After a purchase the
// app posts the purchase token; Google also pushes every later change through
// Pub/Sub, and the hourly sync catches what both miss.
//
// Google refunds a purchase that is not acknowledged within three days.
// Budgero acknowledges only after the subscription is stored, so a purchase
// that gives no access is never kept.

var (
	errPurchaseNotLinked = errors.New("purchase carries no Budgero user")
	errPurchasePending   = errors.New("purchase is not paid yet")
)

// Real-time developer notification types Budgero treats specially.
const (
	googleNotificationRenewed   = 2
	googleNotificationPurchased = 4
)

// maxPurchaseTokenLength bounds the token a client can send (real ones are
// around 150 characters).
const maxPurchaseTokenLength = 1024

func (s *SubscriptionService) setUpGooglePlay(cfg *config.Config) {
	if cfg == nil || !cfg.GooglePlay.Enabled() {
		return
	}
	client, err := googleplay.NewClient(&cfg.GooglePlay)
	if err != nil {
		log.Error().Err(err).Msg("Google Play purchases are off")
		return
	}
	s.googlePlay = googleplay.NewPaymentProvider(client)
	s.managed[domain.PaymentProviderGooglePlay] = s.googlePlay
	s.variants[domain.PaymentProviderGooglePlay] = &variantCache{}
	if cfg.GooglePlay.WebhookEnabled() {
		s.googlePushVerifier = google.NewIDTokenVerifier(cfg.GooglePlay.PushAudience)
	} else {
		log.Warn().Msg("Google Play notifications are not configured; changes arrive with the hourly sync")
	}
}

// liveElsewhere reports whether the user pays for a subscription at a
// provider other than Google Play.
func liveElsewhere(user *domain.User) bool {
	if user.SubscriptionID == nil || *user.SubscriptionID == "" || user.PaymentProvider == domain.PaymentProviderGooglePlay {
		return false
	}
	switch user.EffectiveSubscriptionStatus() {
	case domain.SubscriptionActive, domain.SubscriptionPastDue:
		return true
	}
	return false
}

// applyGooglePurchase stores a purchase on the user it belongs to and then
// acknowledges it.
func (s *SubscriptionService) applyGooglePurchase(ctx context.Context, p *googleplay.Purchase, created bool) error {
	if p.Pending {
		return errPurchasePending
	}
	if p.UserID == "" {
		return errPurchaseNotLinked
	}
	user, err := s.users.GetByID(ctx, p.UserID)
	if err == nil {
		if liveElsewhere(user) {
			// Not acknowledged, so Google gives the money back.
			return errOtherProvider
		}
		// A plan change is a new purchase that replaces a running one.
		if p.LinkedToken != "" && user.SubscriptionID != nil && *user.SubscriptionID == p.LinkedToken &&
			user.SubscriptionStatus == domain.SubscriptionActive {
			created = false
		}
	}
	// An unknown user is handled like in the other webhooks.
	if err := s.applySubscription(ctx, s.googlePlay, &p.SubscriptionSnapshot, created); err != nil {
		return err
	}
	return s.acknowledgeGooglePurchase(ctx, p)
}

func (s *SubscriptionService) acknowledgeGooglePurchase(ctx context.Context, p *googleplay.Purchase) error {
	if !p.NeedsAcknowledge || p.Status == domain.SubscriptionExpired {
		return nil
	}
	return s.googlePlay.Acknowledge(ctx, p.ID)
}

// syncGooglePlayUser is the hourly refresh of one user's Google Play
// subscription. It also repeats an acknowledgement that failed before.
func (s *SubscriptionService) syncGooglePlayUser(ctx context.Context, user *domain.User, token string) error {
	p, err := s.googlePlay.Purchase(ctx, token)
	if err != nil {
		return err
	}
	if p.Pending {
		return errPurchasePending
	}
	if p.VariantID == "" && user.VariantID != nil {
		p.VariantID = *user.VariantID // Google forgot the purchase; keep what we know
	}
	if p.EndsAt == nil {
		p.EndsAt, p.CurrentPeriodEnd = user.SubscriptionEndsAt, user.CurrentPeriodEnd
	}
	if err := s.applySnapshot(ctx, user.ID, domain.PaymentProviderGooglePlay, &p.SubscriptionSnapshot, user.TrialEndsAt); err != nil {
		return err
	}
	return s.acknowledgeGooglePurchase(ctx, p)
}

func (h *Handlers) googlePlayEnabled() error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	if h.subscriptionSvc.googlePlay == nil {
		return echo.NewHTTPError(http.StatusNotFound, "google play purchases are not enabled")
	}
	return nil
}

// GetGooglePlayConfig tells the Android app which product to sell and the
// account ID to put on the purchase. 404 means purchases are off.
func (h *Handlers) GetGooglePlayConfig(c echo.Context) error {
	if err := h.googlePlayEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}
	return c.JSON(http.StatusOK, map[string]string{
		"product_id": h.subscriptionSvc.googlePlay.Client().ProductID(),
		"account_id": userID,
	})
}

// VerifyGooglePlayPurchaseRequest carries a purchase token from the app.
type VerifyGooglePlayPurchaseRequest struct {
	PurchaseToken string `json:"purchase_token"`
}

// VerifyGooglePlayPurchase checks a purchase made in the app with Google and
// activates it. The app also sends purchases it finds on the device (restore).
func (h *Handlers) VerifyGooglePlayPurchase(c echo.Context) error {
	if err := h.googlePlayEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}
	var req VerifyGooglePlayPurchaseRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	token := strings.TrimSpace(req.PurchaseToken)
	if token == "" || len(token) > maxPurchaseTokenLength {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid purchase token")
	}

	ctx := c.Request().Context()
	p, err := h.subscriptionSvc.googlePlay.Purchase(ctx, token)
	switch {
	case googleplay.IsUnknownToken(err), errors.Is(err, googleplay.ErrOtherProduct):
		return echo.NewHTTPError(http.StatusBadRequest, "unknown purchase")
	case err != nil:
		return middleware.InternalError(http.StatusBadGateway, "could not check the purchase with Google", err)
	}
	if p.UserID != userID {
		// The Google account on this phone paid for another Budgero account.
		log.Warn().Str("user_id", userID).Bool("linked", p.UserID != "").Msg("Google Play purchase belongs to another account")
		return echo.NewHTTPError(http.StatusForbidden, "purchase belongs to another account")
	}

	switch err := h.subscriptionSvc.applyGooglePurchase(ctx, p, true); {
	case errors.Is(err, errPurchasePending):
		return c.JSON(http.StatusAccepted, map[string]string{"status": "pending"})
	case errors.Is(err, errOtherProvider):
		return echo.NewHTTPError(http.StatusConflict, "subscription already active")
	case err != nil:
		return internalErr("failed to activate the purchase", err)
	}
	return c.JSON(http.StatusOK, map[string]string{"status": p.Status})
}

// googlePushMessage is a Pub/Sub push delivery; Data is base64 in JSON.
type googlePushMessage struct {
	Message struct {
		MessageID string `json:"messageId"`
		Data      []byte `json:"data"`
	} `json:"message"`
}

// googleNotification is a real-time developer notification.
type googleNotification struct {
	PackageName              string `json:"packageName"`
	SubscriptionNotification *struct {
		NotificationType int    `json:"notificationType"`
		PurchaseToken    string `json:"purchaseToken"`
	} `json:"subscriptionNotification"`
	VoidedPurchaseNotification *struct {
		PurchaseToken string `json:"purchaseToken"`
		ProductType   int    `json:"productType"`
	} `json:"voidedPurchaseNotification"`
}

// purchase returns the notification's subscription token and type.
func (n *googleNotification) purchase() (token string, notificationType int) {
	switch {
	case n.SubscriptionNotification != nil:
		return n.SubscriptionNotification.PurchaseToken, n.SubscriptionNotification.NotificationType
	case n.VoidedPurchaseNotification != nil && n.VoidedPurchaseNotification.ProductType == 1:
		return n.VoidedPurchaseNotification.PurchaseToken, 0
	}
	return "", 0
}

// HandleGooglePlayWebhook processes real-time developer notifications pushed
// by Pub/Sub. A notification only names the purchase; its state is read from
// Google. Failures return 500 so Pub/Sub retries.
func (h *Handlers) HandleGooglePlayWebhook(c echo.Context) error {
	if err := h.googlePlayEnabled(); err != nil {
		return err
	}
	s := h.subscriptionSvc
	if s.googlePushVerifier == nil {
		return echo.NewHTTPError(http.StatusNotFound, "google play notifications are not enabled")
	}
	ctx := c.Request().Context()
	bearer, ok := strings.CutPrefix(c.Request().Header.Get(echo.HeaderAuthorization), "Bearer ")
	if !ok {
		return echo.NewHTTPError(http.StatusUnauthorized, "Missing token")
	}
	identity, err := s.googlePushVerifier.Verify(ctx, bearer)
	if err != nil || !strings.EqualFold(identity.Email, s.cfg.GooglePlay.PushServiceAccount) {
		log.Warn().Err(err).Msg("Google Play webhook: invalid token")
		return echo.NewHTTPError(http.StatusUnauthorized, "Invalid token")
	}

	body, err := readLimitedBody(c, maxWebhookBodyBytes, "webhook body too large", "Failed to read request body")
	if err != nil {
		return err
	}
	var push googlePushMessage
	var note googleNotification
	if json.Unmarshal(body, &push) != nil || json.Unmarshal(push.Message.Data, &note) != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid event format")
	}
	if note.PackageName != s.googlePlay.Client().PackageName() {
		log.Warn().Str("package", truncate(note.PackageName, 100)).Msg("Google Play webhook: other app, ignored")
		return webhookResult(c, nil, "Google Play", "other_app", push.Message.MessageID)
	}
	token, kind := note.purchase()
	log.Info().Str("provider", "googleplay").Int("type", kind).Str("event_id", push.Message.MessageID).Msg("Webhook: received")
	if token == "" {
		log.Info().Str("event_id", push.Message.MessageID).Msg("Google Play webhook: no subscription in the event, ignored")
		return webhookResult(c, nil, "Google Play", "other", push.Message.MessageID)
	}
	err = s.handleGoogleNotification(ctx, token, kind)
	return webhookResult(c, err, "Google Play", "subscription_notification", push.Message.MessageID)
}

func (s *SubscriptionService) handleGoogleNotification(ctx context.Context, token string, kind int) error {
	p, err := s.googlePlay.Purchase(ctx, token)
	if googleplay.IsUnknownToken(err) || errors.Is(err, googleplay.ErrOtherProduct) {
		log.Warn().Err(err).Msg("Google Play webhook: unknown purchase, ignored")
		return nil
	}
	if err != nil {
		return err
	}
	err = s.applyGooglePurchase(ctx, p, kind == googleNotificationPurchased)
	if errors.Is(err, errPurchasePending) || errors.Is(err, errPurchaseNotLinked) {
		log.Info().Err(err).Int("type", kind).Msg("Google Play webhook: ignored")
		return nil
	}
	if err == nil && kind == googleNotificationRenewed && !p.Test && s.analytics != nil && s.analytics.Enabled() {
		s.analytics.Track(p.UserID, analytics.SubscriptionRenewed(analytics.PlanFromInterval(p.Interval), analytics.Price{}))
	}
	return err
}
