package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/external"
	"budgero-server/internal/port/driving"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

func (h *Handlers) ensureSubscriptionsEnabled() error {
	if h.subscriptionsEnabled {
		return nil
	}
	return echo.NewHTTPError(http.StatusNotFound, "subscriptions are disabled in this deployment")
}

// isVariantAllowedForUser gates any request that accepts a variant ID from the
// client. Returns an error if the user isn't allowed to purchase or switch to
// the variant. Mirrors the filter logic in GetAvailablePlans so the catalog,
// checkout, and plan-change endpoints agree on who can see what.
//
// Rules:
//   - If no visible catalog is configured (allowedVariantIDs is empty), allow
//     anything — matches pre-grandfathering behavior.
//   - If the user is in the legacy allow-list, they live in a separate pricing
//     universe: only legacy variants are allowed, everything else (including
//     the normal visible catalog) is rejected. They see and can buy only their
//     grandfathered plans — no choice paralysis, no accidental upgrades.
//   - Otherwise (normal user), only the visible catalog is allowed.
//
// Creem products are checked against CREEM_VISIBLE_PRODUCT_IDS only (no legacy universe there).
func (h *Handlers) isVariantAllowedForUser(userID, provider, variantID string) error {
	if provider != domain.PaymentProviderLemonSqueezy {
		visible := h.visiblePlans[provider]
		if len(visible) == 0 {
			return nil
		}
		if _, ok := visible[variantID]; ok {
			return nil
		}
		return echo.NewHTTPError(http.StatusForbidden, "variant not available")
	}
	if len(h.allowedVariantIDs) == 0 {
		return nil
	}
	if _, isLegacyUser := h.legacyUserIDs[userID]; isLegacyUser {
		if _, isLegacyVariant := h.legacyVariantIDs[variantID]; isLegacyVariant {
			return nil
		}
		return echo.NewHTTPError(http.StatusForbidden, "variant not available")
	}
	if _, ok := h.allowedVariantIDs[variantID]; ok {
		return nil
	}
	return echo.NewHTTPError(http.StatusForbidden, "variant not available")
}

// GetSubscriptionStatus returns the current subscription status
func (h *Handlers) GetSubscriptionStatus(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}

	ctx := c.Request().Context()
	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"subscription_status":  user.EffectiveSubscriptionStatus(),
		"subscription_id":      user.SubscriptionID,
		"customer_id":          user.CustomerID,
		"variant_id":           user.VariantID,
		"trial_ends_at":        user.TrialEndsAt,
		"subscription_ends_at": user.SubscriptionEndsAt,
		"current_period_end":   user.CurrentPeriodEnd,
		"has_beta_access":      user.HasBetaAccess,
		"beta_expires_at":      user.BetaExpiresAt,
		"is_founding_member":   user.IsFoundingMember,
		"payment_provider":     user.PaymentProvider,
	})
}

// GetSubscriptionDetails returns enriched subscription details from LemonSqueezy
func (h *Handlers) GetSubscriptionDetails(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}

	ctx := c.Request().Context()
	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}

	if user.SubscriptionID == nil || *user.SubscriptionID == "" {
		return c.JSON(http.StatusOK, map[string]interface{}{
			"subscription": nil,
		})
	}

	details, err := h.subscriptionSvc.GetSubscription(user)
	if err != nil {
		log.Error().Err(err).Msg("Failed to fetch subscription details")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to fetch subscription details")
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"subscription": map[string]interface{}{
			"id":                        details.ID,
			"provider":                  providerOrLS(user.PaymentProvider),
			"status":                    details.Status,
			"variant_id":                details.VariantID,
			"variant_name":              details.VariantName,
			"product_name":              details.ProductName,
			"price_cents":               details.PriceCents,
			"price_formatted":           details.PriceFormatted,
			"interval":                  details.Interval,
			"interval_count":            details.IntervalCount,
			"current_period_end":        details.CurrentPeriodEnd,
			"trial_ends_at":             details.TrialEndsAt,
			"ends_at":                   details.EndsAt,
			"renews_at":                 details.RenewsAt,
			"card_brand":                details.CardBrand,
			"card_last_four":            details.CardLastFour,
			"customer_portal_url":       details.CustomerPortal,
			"update_payment_method_url": details.UpdatePaymentURL,
			"latest_invoice":            invoiceToResponse(details.LatestInvoice),
			"upcoming_invoice":          invoiceToResponse(details.UpcomingInvoice),
		},
	})
}

// CreateCheckoutRequest represents the checkout creation request
type CreateCheckoutRequest struct {
	VariantID string `json:"variant_id" validate:"required"`
	// Provider picks the checkout provider; honored only with
	// DEV_TOOLS_ENABLED (QA), ignored in production.
	Provider string `json:"provider,omitempty"`
}

// devProvider returns the requested provider when dev tools are on and it is
// configured, else "".
func (h *Handlers) devProvider(requested string) string {
	if requested == "" || h.cfg == nil || !h.cfg.Features.DevToolsEnabled {
		return ""
	}
	for _, p := range h.subscriptionSvc.AvailableProviders() {
		if p == requested {
			return p
		}
	}
	return ""
}

// CreateCheckoutSession creates a new LemonSqueezy checkout session
func (h *Handlers) CreateCheckoutSession(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}

	var req CreateCheckoutRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}

	if req.VariantID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "variant ID is required")
	}

	provider := h.subscriptionSvc.CheckoutProvider()
	if p := h.devProvider(req.Provider); p != "" {
		provider = p
	}
	if err := h.isVariantAllowedForUser(userID, provider, req.VariantID); err != nil {
		log.Warn().Str("user_id", userID).Str("variant_id", req.VariantID).Msg("Rejected checkout for disallowed variant")
		return err
	}

	ctx := c.Request().Context()
	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}

	// A second checkout on top of a live subscription would bill twice.
	if user.SubscriptionID != nil && *user.SubscriptionID != "" {
		switch user.EffectiveSubscriptionStatus() {
		case domain.SubscriptionActive, domain.SubscriptionPastDue:
			return echo.NewHTTPError(http.StatusConflict, "subscription already active")
		}
	}

	checkout, err := h.subscriptionSvc.CreateCheckoutWith(provider, userID, h.checkoutEmail(ctx, user), req.VariantID)
	if err != nil {
		log.Error().Err(err).Str("provider", provider).Msg("Failed to create checkout session")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to create checkout session")
	}

	resp := map[string]string{
		"provider": provider,
		"url":      checkout.URL,
	}
	return c.JSON(http.StatusOK, resp)
}

// checkoutEmail returns the email to prefill at checkout. New users start with
// a clerkID@clerk.user placeholder until the background Clerk sync runs, so a
// placeholder is resolved from Clerk first; if that fails, no email is sent
// and the checkout asks the customer for it (never the placeholder, which
// would become the provider's customer record).
func (h *Handlers) checkoutEmail(ctx context.Context, user *domain.User) string {
	if !strings.HasSuffix(strings.ToLower(user.Email), "@clerk.user") {
		return user.Email
	}
	if h.usecases != nil && h.usecases.ClerkSync != nil && h.cfg != nil && h.cfg.Auth.ClerkSecretKey != "" {
		if synced, err := h.usecases.ClerkSync.SyncOrCreateUser(ctx, user.ID); err == nil &&
			!strings.HasSuffix(strings.ToLower(synced.Email), "@clerk.user") {
			return synced.Email
		}
	}
	log.Warn().Str("user_id", user.ID).Msg("Checkout without email: Clerk email not available yet")
	return ""
}

// GetCustomerPortal returns a customer portal URL
func (h *Handlers) GetCustomerPortal(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}

	ctx := c.Request().Context()
	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}

	portalURL, err := h.subscriptionSvc.GetCustomerPortalURL(ctx, user)
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "no active subscription")
	}

	return c.JSON(http.StatusOK, map[string]string{
		"url": portalURL,
	})
}

// HandleLemonSqueezyWebhook handles webhook events from LemonSqueezy
func (h *Handlers) HandleLemonSqueezyWebhook(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	return h.subscriptionSvc.HandleWebhook(c)
}

// HandleCreemWebhook handles webhook events from Creem.
func (h *Handlers) HandleCreemWebhook(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	return h.subscriptionSvc.HandleCreemWebhook(c)
}

// CancelSubscriptionRequest is the optional body of POST /subscription/cancel.
// Old clients send no body; the cancel works the same either way.
type CancelSubscriptionRequest struct {
	Reason     string `json:"reason"`
	Note       string `json:"note"`
	AppVersion string `json:"app_version"`
}

// maxCancelRequestBytes bounds the cancel body read: a 2,000-character note
// is at most 8 KB of UTF-8, plus JSON escaping.
const maxCancelRequestBytes = 64 << 10

// readCancelRequest reads the optional cancel body. A missing or unreadable
// body yields an empty request: the reason is only feedback and must never
// block a cancel.
func readCancelRequest(c echo.Context) CancelSubscriptionRequest {
	var req CancelSubscriptionRequest
	if c.Request().Body == nil {
		return req
	}
	raw, err := io.ReadAll(io.LimitReader(c.Request().Body, maxCancelRequestBytes))
	if err != nil || strings.TrimSpace(string(raw)) == "" {
		return req
	}
	if err := json.Unmarshal(raw, &req); err != nil {
		log.Warn().Err(err).Msg("cancel subscription: ignoring unreadable body")
		return CancelSubscriptionRequest{}
	}
	return req
}

// recordCancellation stores the cancel reason and note in user_feedback.
// A storage failure is logged; the cancel has already happened.
func (h *Handlers) recordCancellation(c echo.Context, userID string, req CancelSubscriptionRequest) {
	if h.services.Feedback == nil {
		return
	}
	_, err := h.services.Feedback.RecordCancellation(c.Request().Context(), userID, &driving.CancellationFeedback{
		Reason:     req.Reason,
		Note:       req.Note,
		AppVersion: truncate(req.AppVersion, 64),
		UserAgent:  truncate(c.Request().UserAgent(), 512),
	})
	if err != nil {
		log.Error().Err(err).Str("user_id", userID).Msg("failed to store cancellation feedback")
	}
}

// CancelSubscription cancels the user's subscription. The optional body
// carries the reason and note from the cancel dialog; after a successful
// cancel they are stored as a "cancellation" feedback row.
func (h *Handlers) CancelSubscription(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}
	req := readCancelRequest(c)

	ctx := c.Request().Context()
	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}

	if user.SubscriptionID == nil || *user.SubscriptionID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "no active subscription")
	}

	if h.subscriptionSvc.IsManaged(user) {
		if err := h.subscriptionSvc.ManagedCancel(ctx, user); err != nil {
			log.Error().Err(err).Str("provider", user.PaymentProvider).Msg("Failed to cancel subscription")
			return echo.NewHTTPError(http.StatusInternalServerError, "failed to cancel subscription")
		}
		h.recordCancellation(c, userID, req)
		return c.JSON(http.StatusOK, map[string]string{"message": "Subscription cancelled successfully"})
	}

	isTestMode := h.cfg.LemonSqueezy.TestMode

	if err := h.subscriptionSvc.CancelSubscription(ctx, userID, *user.SubscriptionID); err != nil {
		log.Error().Err(err).Msg("Failed to cancel subscription")
		if isTestMode {
			return echo.NewHTTPError(http.StatusInternalServerError,
				"Cancel operation failed. This may be due to LemonSqueezy test mode limitations. Use the billing portal instead.")
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to cancel subscription")
	}

	h.recordCancellation(c, userID, req)
	return c.JSON(http.StatusOK, map[string]string{
		"message": "Subscription cancelled successfully",
	})
}

// ResumeSubscription resumes a cancelled subscription
func (h *Handlers) ResumeSubscription(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}

	ctx := c.Request().Context()
	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}

	if user.SubscriptionID == nil || *user.SubscriptionID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "no subscription found")
	}

	if user.SubscriptionStatus != domain.SubscriptionCancelled {
		return echo.NewHTTPError(http.StatusBadRequest, "subscription is not cancelled")
	}

	if h.subscriptionSvc.IsManaged(user) {
		if err := h.subscriptionSvc.ManagedResume(ctx, user); err != nil {
			log.Error().Err(err).Str("provider", user.PaymentProvider).Msg("Failed to resume subscription")
			return echo.NewHTTPError(http.StatusInternalServerError, "failed to resume subscription")
		}
		return c.JSON(http.StatusOK, map[string]string{"message": "Subscription resumed successfully"})
	}

	if err := h.subscriptionSvc.ResumeSubscription(ctx, userID, *user.SubscriptionID, user.TrialEndsAt); err != nil {
		log.Error().Err(err).Msg("Failed to resume subscription")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to resume subscription")
	}

	return c.JSON(http.StatusOK, map[string]string{
		"message": "Subscription resumed successfully",
	})
}

// UpdateSubscriptionPlanRequest represents the request to update a subscription plan
type UpdateSubscriptionPlanRequest struct {
	VariantID string `json:"variant_id" validate:"required"`
}

// UpdateSubscriptionPlan updates the subscription to a different plan
func (h *Handlers) UpdateSubscriptionPlan(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}

	var req UpdateSubscriptionPlanRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}

	ctx := c.Request().Context()
	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}

	if user.SubscriptionID == nil || *user.SubscriptionID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "no active subscription")
	}

	if req.VariantID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "variant ID is required")
	}

	if err := h.isVariantAllowedForUser(userID, providerOrLS(user.PaymentProvider), req.VariantID); err != nil {
		log.Warn().Str("user_id", userID).Str("variant_id", req.VariantID).Msg("Rejected plan change for disallowed variant")
		return err
	}

	if h.subscriptionSvc.IsManaged(user) {
		if err := h.subscriptionSvc.ManagedChangePlan(ctx, user, req.VariantID); err != nil {
			log.Error().Err(err).Str("provider", user.PaymentProvider).Msg("Failed to update subscription plan")
			return echo.NewHTTPError(http.StatusInternalServerError, "failed to update subscription plan")
		}
		return c.JSON(http.StatusOK, map[string]string{"message": "Subscription plan updated successfully"})
	}

	if err := h.subscriptionSvc.UpdatePlan(ctx, userID, *user.SubscriptionID, req.VariantID,
		user.SubscriptionStatus, user.SubscriptionID, user.CustomerID,
		user.SubscriptionEndsAt, user.TrialEndsAt); err != nil {
		log.Error().Err(err).Msg("Failed to update subscription plan")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to update subscription plan")
	}

	return c.JSON(http.StatusOK, map[string]string{
		"message": "Subscription plan updated successfully",
	})
}

// GetAvailablePlans returns all available subscription plans/variants
func (h *Handlers) GetAvailablePlans(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}

	if !h.subscriptionSvc.IsEnabled() {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "subscription catalog unavailable")
	}

	userID := middleware.GetUserIDFromContext(c)
	var user *domain.User
	if userID != "" {
		if u, err := h.services.User.GetByID(c.Request().Context(), userID); err == nil {
			user = u
		}
	}
	provider := h.subscriptionSvc.PlansProvider(user)
	if p := h.devProvider(c.QueryParam("provider")); p != "" {
		provider = p
	}

	variants, err := h.subscriptionSvc.GetVariants(provider)
	if err != nil {
		log.Error().Err(err).Msg("Failed to get variants")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to fetch available plans")
	}

	// Legacy grandfathering: users in LEMONSQUEEZY_LEGACY_USER_IDS retain
	// visibility of variants in LEMONSQUEEZY_LEGACY_VARIANT_IDS even when those
	// variants are filtered out of the normal visible catalog. This lets
	// specific users (e.g. founder-era supporters) repurchase at their original
	// pricing after a lapse, without opening that door to everyone. The same
	// rules are enforced on checkout and plan-change via isVariantAllowedForUser.

	plans := make([]map[string]interface{}, 0)
	for _, v := range variants {
		if !v.IsSubscription {
			continue
		}

		if err := h.isVariantAllowedForUser(userID, provider, v.ID); err != nil {
			continue
		}

		plans = append(plans, map[string]interface{}{
			"id":              v.ID,
			"name":            v.Name,
			"description":     v.Description,
			"price":           v.Price,
			"price_formatted": v.PriceFormatted,
			"interval":        v.Interval,
			"interval_count":  v.IntervalCount,
			"is_subscription": v.IsSubscription,
			"sort":            v.Sort,
		})
	}

	resp := map[string]interface{}{
		"plans":    plans,
		"provider": provider,
	}
	if h.cfg != nil && h.cfg.Features.DevToolsEnabled {
		resp["available_providers"] = h.subscriptionSvc.AvailableProviders()
	}
	return c.JSON(http.StatusOK, resp)
}

// GetSubscriptionInvoices retrieves the user's subscription invoices
func (h *Handlers) GetSubscriptionInvoices(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}

	ctx := c.Request().Context()
	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}

	if user.SubscriptionID == nil || *user.SubscriptionID == "" {
		return c.JSON(http.StatusOK, map[string]interface{}{
			"invoices": []interface{}{},
		})
	}

	invoices, err := h.subscriptionSvc.GetInvoices(user)
	if err != nil {
		log.Warn().Err(err).Msg("Failed to get invoices")
		return c.JSON(http.StatusOK, map[string]interface{}{
			"invoices": []interface{}{},
		})
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"invoices": invoices,
	})
}

// providerOrLS returns the stored provider; rows from before the
// payment_provider column are Lemon Squeezy.
func providerOrLS(provider string) string {
	if provider == "" {
		return domain.PaymentProviderLemonSqueezy
	}
	return provider
}

func invoiceToResponse(inv *external.Invoice) map[string]interface{} {
	if inv == nil {
		return nil
	}

	resp := map[string]interface{}{
		"id":                       inv.ID,
		"subscription_id":          inv.SubscriptionID,
		"billing_reason":           inv.BillingReason,
		"status":                   inv.Status,
		"status_formatted":         inv.StatusFormatted,
		"card_brand":               inv.CardBrand,
		"card_last_four":           inv.CardLastFour,
		"currency":                 inv.Currency,
		"currency_rate":            inv.CurrencyRate,
		"subtotal":                 inv.Subtotal,
		"subtotal_formatted":       inv.SubtotalFormatted,
		"discount_total":           inv.DiscountTotal,
		"discount_total_formatted": inv.DiscountTotalFormatted,
		"tax":                      inv.Tax,
		"tax_formatted":            inv.TaxFormatted,
		"total":                    inv.Total,
		"total_formatted":          inv.TotalFormatted,
		"invoice_url":              inv.InvoiceURL,
		"refunded":                 inv.Refunded,
		"test_mode":                inv.TestMode,
	}

	if !inv.CreatedAt.IsZero() {
		resp["created_at"] = inv.CreatedAt.Format(time.RFC3339)
	}

	if !inv.UpdatedAt.IsZero() {
		resp["updated_at"] = inv.UpdatedAt.Format(time.RFC3339)
	}

	if inv.RefundedAt != nil && !inv.RefundedAt.IsZero() {
		resp["refunded_at"] = inv.RefundedAt.Format(time.RFC3339)
	}

	return resp
}
