package handler

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	synchub "budgero-server/internal/adapter/driving/http/websocket"
	"budgero-server/internal/application"
	"budgero-server/internal/domain"

	clerk "github.com/clerk/clerk-sdk-go/v2"
	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

const defaultAdminUserDetailsWindowDays = 365

// GetAdminStats returns dashboard statistics
func (h *Handlers) GetAdminStats(c echo.Context) error {
	if h.selfHostMode {
		return echo.NewHTTPError(http.StatusNotFound, "saas admin dashboard unavailable in self-host mode")
	}

	ctx := c.Request().Context()
	stats, err := h.services.Admin.GetStats(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to get stats")
	}

	// MRR comes from the billing ledger (every provider) once it has data;
	// before that, from Lemon Squeezy's API.
	if stats.LedgerMRRCents != nil {
		stats.MRR = int(math.Round(*stats.LedgerMRRCents))
		return c.JSON(http.StatusOK, stats)
	}
	if revenueStats, err := h.subscriptionSvc.GetRevenueStats(); err != nil {
		log.Warn().Err(err).Msg("Failed to fetch revenue stats")
		stats.MRR = int(stats.PaidUsers) * 800
		stats.TotalRevenue = stats.MRR
	} else {
		stats.MRR = revenueStats.MRR
		stats.TotalRevenue = revenueStats.TotalRevenue
	}

	return c.JSON(http.StatusOK, stats)
}

// GetAdminUsers returns all users with detailed information
func (h *Handlers) GetAdminUsers(c echo.Context) error {
	if h.selfHostMode {
		return echo.NewHTTPError(http.StatusNotFound, "saas admin users unavailable in self-host mode")
	}

	ctx := c.Request().Context()
	users, err := h.services.Admin.ListUsers(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to query users")
	}

	return c.JSON(http.StatusOK, users)
}

// GetAdminUserDetails returns an aggregated admin details payload for a single SaaS user.
func (h *Handlers) GetAdminUserDetails(c echo.Context) error {
	if h.selfHostMode {
		return echo.NewHTTPError(http.StatusNotFound, "saas admin users unavailable in self-host mode")
	}

	windowDays := defaultAdminUserDetailsWindowDays
	if rawWindowDays := strings.TrimSpace(c.QueryParam("windowDays")); rawWindowDays != "" {
		parsed, err := strconv.Atoi(rawWindowDays)
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid windowDays")
		}
		windowDays = parsed
	}

	details, err := h.services.Admin.GetUserDetails(c.Request().Context(), c.Param("id"), windowDays)
	if err != nil {
		return mapServiceError(err)
	}

	return c.JSON(http.StatusOK, details)
}

// GrantAdminFoundingMemberAccess grants lifetime access to a user (admin version)
func (h *Handlers) GrantAdminFoundingMemberAccess(c echo.Context) error {
	userID := c.Param("id")
	ctx := c.Request().Context()

	if err := h.services.Entitlement.GrantFoundingMember(ctx, userID); err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to grant founding member access")
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"success": true,
		"message": "Founding member access granted",
	})
}

// GrantBetaAccess grants beta access to a user
func (h *Handlers) GrantBetaAccess(c echo.Context) error {
	userID := c.Param("id")
	ctx := c.Request().Context()

	var req struct {
		Days int `json:"days"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request")
	}

	if req.Days <= 0 {
		req.Days = 30
	}

	expiresAt := time.Now().AddDate(0, 0, req.Days)
	if err := h.services.Entitlement.GrantBetaAccess(ctx, userID, expiresAt); err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to grant beta access")
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"success": true,
		"message": fmt.Sprintf("Beta access granted for %d days", req.Days),
	})
}

// RevokeUserAccess revokes all access for a user
func (h *Handlers) RevokeUserAccess(c echo.Context) error {
	userID := c.Param("id")
	ctx := c.Request().Context()

	if err := h.services.Admin.RevokeAllAccess(ctx, userID); err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to revoke access")
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"success": true,
		"message": "Access revoked",
	})
}

// ResetUserData clears a user's stored data flags and deletes their database file.
func (h *Handlers) ResetUserData(c echo.Context) error {
	userID := c.Param("id")
	if userID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "user id is required")
	}

	ctx := c.Request().Context()
	spaceIDs, err := h.services.User.ResetData(ctx, userID)
	if err != nil {
		if errors.Is(err, domain.ErrUserNotFound) {
			return echo.NewHTTPError(http.StatusNotFound, "user not found")
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to reset user data")
	}

	if h.syncHub != nil {
		for _, spaceID := range spaceIDs {
			if err := h.syncHub.ResetSpace(spaceID); err != nil {
				log.Error().Err(err).Str("user_id", userID).Str("space_id", spaceID).Msg("failed to reset sync state for space")
			}
		}
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"success": true,
		"message": "User data reset successfully",
	})
}

// MakeAdminInstructions returns instructions for granting a user admin
// access. Admin status is derived from the ADMIN_EMAILS configuration, not
// persisted, so this handler only looks the user up and reports the email to
// add.
func (h *Handlers) MakeAdminInstructions(c echo.Context) error {
	userID := c.Param("id")
	ctx := c.Request().Context()

	user, err := h.services.User.GetByID(ctx, userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"success": true,
		"message": fmt.Sprintf("To complete admin setup, add %s to ADMIN_EMAILS environment variable", user.Email),
	})
}

// BlockUser marks a user as blocked, preventing login/API access.
func (h *Handlers) BlockUser(c echo.Context) error {
	userID := c.Param("id")
	ctx := c.Request().Context()

	if err := h.services.User.Block(ctx, userID, true); err != nil {
		if errors.Is(err, domain.ErrUserNotFound) {
			return echo.NewHTTPError(http.StatusNotFound, "user not found")
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to block user")
	}

	// Live sockets were authorized before the block; drop them so the user
	// can't keep syncing. Reconnects are refused by the WebSocket handler.
	if h.syncHub != nil {
		h.syncHub.CloseAllUserClients(userID, synchub.CloseReasonBlocked)
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"success": true,
		"message": "User blocked",
	})
}

// UnblockUser removes the block flag from a user.
func (h *Handlers) UnblockUser(c echo.Context) error {
	userID := c.Param("id")
	ctx := c.Request().Context()

	if err := h.services.User.Block(ctx, userID, false); err != nil {
		if errors.Is(err, domain.ErrUserNotFound) {
			return echo.NewHTTPError(http.StatusNotFound, "user not found")
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to unblock user")
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"success": true,
		"message": "User unblocked",
	})
}

// SyncClerkUsers pulls users from Clerk and ensures local DB entries are created/updated.
func (h *Handlers) SyncClerkUsers(c echo.Context) error {
	ctx := c.Request().Context()
	res, err := h.syncClerkUsers(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, err.Error())
	}

	return c.JSON(http.StatusOK, res)
}

// SyncLemonSqueezy refreshes subscription status for users with a subscription ID.
func (h *Handlers) SyncLemonSqueezy(c echo.Context) error {
	if err := h.ensureSubscriptionsEnabled(); err != nil {
		return err
	}
	ctx := c.Request().Context()
	res, err := h.syncLemonSqueezySubscriptions(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	}

	return c.JSON(http.StatusOK, res)
}

// MigrateInactiveToTrial migrates existing inactive users to the self-managed trial system.
func (h *Handlers) MigrateInactiveToTrial(c echo.Context) error {
	trialDays := h.cfg.Features.TrialDurationDays
	if trialDays <= 0 {
		trialDays = 35
	}

	ctx := c.Request().Context()
	rowsAffected, err := h.services.Admin.BackfillTrialForInactiveUsers(ctx, trialDays)
	if err != nil {
		log.Error().Err(err).Msg("Failed to migrate inactive users to trial")
		return echo.NewHTTPError(http.StatusInternalServerError, "migration failed: "+err.Error())
	}

	log.Info().Int64("users_migrated", rowsAffected).Int("trial_days", trialDays).Msg("Successfully migrated inactive users to trial")

	return c.JSON(http.StatusOK, map[string]interface{}{
		"status":         "ok",
		"users_migrated": rowsAffected,
		"trial_days":     trialDays,
	})
}

// Helper functions for Clerk user extraction
func extractClerkEmail(cu *clerk.User) string {
	if cu.PrimaryEmailAddressID != nil {
		for _, ea := range cu.EmailAddresses {
			if ea.ID == *cu.PrimaryEmailAddressID {
				return ea.EmailAddress
			}
		}
	}
	if len(cu.EmailAddresses) > 0 {
		return cu.EmailAddresses[0].EmailAddress
	}
	return cu.ID + "@clerk.user"
}

func extractClerkName(cu *clerk.User) string {
	if cu.FirstName != nil && *cu.FirstName != "" {
		return *cu.FirstName
	}
	if cu.Username != nil && *cu.Username != "" {
		return *cu.Username
	}
	return "User"
}

// GetAdminStickinessAnalytics returns DAU/MAU stickiness series + signup-
// cohort retention matrix. Query params:
//
//	from         RFC3339 timestamp. Defaults to 90 days ago.
//	to           RFC3339 timestamp. Defaults to now.
//	cohort       one of "daily" | "weekly" | "monthly". Defaults to "weekly".
//	max_day_n    integer 1..180. Defaults to 30.
//
// SaaS-only: returns 404 in self-host mode.
func (h *Handlers) GetAdminStickinessAnalytics(c echo.Context) error {
	if h.selfHostMode {
		return echo.NewHTTPError(http.StatusNotFound, "saas admin dashboard unavailable in self-host mode")
	}

	now := time.Now().UTC()
	from := now.Add(-90 * 24 * time.Hour)
	to := now
	cohortGranularity := domain.AnalyticsGranularityWeekly
	maxDayN := 30

	if s := c.QueryParam("from"); s != "" {
		t, err := time.Parse(time.RFC3339, s)
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid from: must be RFC3339")
		}
		from = t
	}
	if s := c.QueryParam("to"); s != "" {
		t, err := time.Parse(time.RFC3339, s)
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid to: must be RFC3339")
		}
		to = t
	}
	if s := c.QueryParam("cohort"); s != "" {
		g := domain.AnalyticsGranularity(strings.ToLower(s))
		if !g.IsValid() {
			return echo.NewHTTPError(http.StatusBadRequest, "cohort must be daily, weekly, or monthly")
		}
		cohortGranularity = g
	}
	if s := c.QueryParam("max_day_n"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 || n > 180 {
			return echo.NewHTTPError(http.StatusBadRequest, "max_day_n must be an integer in [1,180]")
		}
		maxDayN = n
	}
	if !from.Before(to) {
		return echo.NewHTTPError(http.StatusBadRequest, "from must be before to")
	}

	out, err := h.services.Admin.GetStickinessAnalytics(c.Request().Context(), domain.StickinessAnalyticsParams{
		From:              from,
		To:                to,
		CohortGranularity: cohortGranularity,
		MaxDayN:           maxDayN,
	})
	if err != nil {
		log.Error().Err(err).Msg("stickiness analytics query failed")
		return echo.NewHTTPError(http.StatusInternalServerError, "analytics query failed")
	}
	return c.JSON(http.StatusOK, out)
}

// GetAdminSelfHostInstalls returns weekly active self-host installs (distinct
// update-check senders) and self-host pings per version. SaaS only: the
// counts come from the update-check endpoint, which only SaaS records.
func (h *Handlers) GetAdminSelfHostInstalls(c echo.Context) error {
	if h.selfHostMode {
		return echo.NewHTTPError(http.StatusNotFound, "saas admin dashboard unavailable in self-host mode")
	}
	summary, err := h.services.UpdatePing.SelfHostSummary(c.Request().Context(), 12, 14)
	if err != nil {
		log.Error().Err(err).Msg("failed to load self-host install counts")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load self-host install counts")
	}
	return c.JSON(http.StatusOK, summary)
}

// GetAdminSignups returns signups per day, week or month (granularity) for
// the UTC days from..to, both inclusive. Defaults: the last 90 days, daily.
// SaaS only, like the rest of the growth analytics.
func (h *Handlers) GetAdminSignups(c echo.Context) error {
	if h.selfHostMode {
		return echo.NewHTTPError(http.StatusNotFound, "saas admin dashboard unavailable in self-host mode")
	}
	to := time.Now().UTC()
	from := to.AddDate(0, 0, -89)
	granularity := domain.AnalyticsGranularityDaily
	for name, dst := range map[string]*time.Time{"from": &from, "to": &to} {
		if s := c.QueryParam(name); s != "" {
			t, err := time.Parse(time.RFC3339, s)
			if err != nil {
				return echo.NewHTTPError(http.StatusBadRequest, "invalid "+name+": must be RFC3339")
			}
			*dst = t
		}
	}
	if s := c.QueryParam("granularity"); s != "" {
		granularity = domain.AnalyticsGranularity(strings.ToLower(s))
		if !granularity.IsValid() {
			return echo.NewHTTPError(http.StatusBadRequest, "granularity must be daily, weekly, or monthly")
		}
	}
	if to.Before(from) {
		return echo.NewHTTPError(http.StatusBadRequest, "from must not be after to")
	}
	if to.Sub(from) > 5*366*24*time.Hour {
		return echo.NewHTTPError(http.StatusBadRequest, "range is limited to 5 years")
	}

	out, err := h.services.Admin.GetSignupSeries(c.Request().Context(), from, to, granularity)
	if err != nil {
		log.Error().Err(err).Msg("signup series query failed")
		return echo.NewHTTPError(http.StatusInternalServerError, "analytics query failed")
	}
	return c.JSON(http.StatusOK, out)
}

// GetAdminRevenue returns the revenue page data (payments, MRR, active
// subscriptions, churn, trial-to-paid cohorts) for the UTC days from..to
// (YYYY-MM-DD, both inclusive) at day, week or month granularity.
// Defaults: the last 12 months, monthly. SaaS only.
func (h *Handlers) GetAdminRevenue(c echo.Context) error {
	if h.selfHostMode {
		return echo.NewHTTPError(http.StatusNotFound, "saas admin dashboard unavailable in self-host mode")
	}
	to := time.Now().UTC()
	from := to.AddDate(-1, 0, 1)
	for name, dst := range map[string]*time.Time{"from": &from, "to": &to} {
		s := c.QueryParam(name)
		if s == "" {
			continue
		}
		t, err := time.Parse("2006-01-02", s)
		if err != nil {
			if t, err = time.Parse(time.RFC3339, s); err != nil {
				return echo.NewHTTPError(http.StatusBadRequest, "invalid "+name+": use YYYY-MM-DD")
			}
		}
		*dst = t
	}
	granularity, err := application.RevenueGranularity(c.QueryParam("granularity"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	}
	if to.Before(from) {
		return echo.NewHTTPError(http.StatusBadRequest, "from must not be after to")
	}
	if to.Sub(from) > 5*366*24*time.Hour {
		return echo.NewHTTPError(http.StatusBadRequest, "range is limited to 5 years")
	}
	if granularity == "day" && to.Sub(from) > 400*24*time.Hour {
		return echo.NewHTTPError(http.StatusBadRequest, "daily view is limited to about a year")
	}
	out, err := h.services.Admin.GetRevenueReport(c.Request().Context(), from, to, granularity)
	if err != nil {
		log.Error().Err(err).Msg("revenue report failed")
		return echo.NewHTTPError(http.StatusInternalServerError, "revenue report failed")
	}
	if last := h.ledgerLastSync.Load(); last != nil {
		out.LastSyncAt = last.UTC().Format(time.RFC3339)
	}
	return c.JSON(http.StatusOK, out)
}

// SyncAdminRevenue pulls the payment providers' history into the billing
// ledger now instead of waiting for the hourly run. SaaS only.
func (h *Handlers) SyncAdminRevenue(c echo.Context) error {
	if h.selfHostMode {
		return echo.NewHTTPError(http.StatusNotFound, "saas admin dashboard unavailable in self-host mode")
	}
	ctx, cancel := context.WithTimeout(c.Request().Context(), 5*time.Minute)
	defer cancel()
	res, err := h.services.Admin.SyncBillingLedger(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusConflict, err.Error())
	}
	now := time.Now()
	h.ledgerLastSync.Store(&now)
	return c.JSON(http.StatusOK, res)
}
