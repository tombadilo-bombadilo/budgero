package handler

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/application/email"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// GetFeedbackBroadcastStatus previews the quarterly feedback broadcast:
// eligible recipient count, how many already got this quarter's edition,
// and whether the email service is in dry-run mode.
func (h *Handlers) GetFeedbackBroadcastStatus(c echo.Context) error {
	if h.email == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "email service is disabled")
	}
	status, err := h.email.GetFeedbackBroadcastStatus(c.Request().Context(), time.Now().UTC())
	if err != nil {
		log.Error().Err(err).Msg("failed to compute feedback broadcast status")
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to compute broadcast status")
	}
	return c.JSON(http.StatusOK, status)
}

// SendFeedbackBroadcast sends the quarterly feedback email to all users
// active in the last 30 days. Dedup is per (user, quarter), so re-invoking
// after a partial failure resumes rather than double-sending.
func (h *Handlers) SendFeedbackBroadcast(c echo.Context) error {
	if h.email == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "email service is disabled")
	}
	result, err := h.email.SendFeedbackBroadcast(c.Request().Context(), time.Now().UTC())
	if err != nil {
		log.Error().Err(err).Msg("feedback broadcast failed")
		return echo.NewHTTPError(http.StatusInternalServerError, "feedback broadcast failed")
	}
	return c.JSON(http.StatusOK, result)
}

// ReleaseBroadcastRequest selects the version (default: latest) and an
// optional subject override for the release email.
type ReleaseBroadcastRequest struct {
	Version string `json:"version"`
	Subject string `json:"subject"`
}

func releaseBroadcastError(err error, what string) error {
	switch {
	case errors.Is(err, email.ErrUnknownVersion):
		return echo.NewHTTPError(http.StatusNotFound, "no changelog entry for this version")
	case errors.Is(err, email.ErrBroadcastRunning):
		return echo.NewHTTPError(http.StatusConflict, err.Error())
	}
	log.Error().Err(err).Msg(what)
	return echo.NewHTTPError(http.StatusInternalServerError, what)
}

// GetReleaseBroadcastStatus previews the release email broadcast for
// ?version= (default: latest changelog entry): recipients, already sent,
// opted out, dry-run flag and the progress of a running send.
func (h *Handlers) GetReleaseBroadcastStatus(c echo.Context) error {
	if h.email == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "email service is disabled")
	}
	status, err := h.email.GetReleaseBroadcastStatus(c.Request().Context(), c.QueryParam("version"))
	if err != nil {
		return releaseBroadcastError(err, "failed to compute release broadcast status")
	}
	return c.JSON(http.StatusOK, status)
}

// GetReleaseBroadcastPreview renders the release email for ?version= as the
// requesting admin would get it (placeholder unsubscribe link).
func (h *Handlers) GetReleaseBroadcastPreview(c echo.Context) error {
	if h.email == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "email service is disabled")
	}
	entry, err := email.ResolveRelease(c.QueryParam("version"))
	if err != nil {
		return releaseBroadcastError(err, "failed to render release email")
	}
	firstName := ""
	if user, userErr := h.services.User.GetByID(c.Request().Context(), middleware.GetUserIDFromContext(c)); userErr == nil {
		firstName = user.Name
	}
	msg, err := h.email.RenderRelease(&entry, "preview@example.com", firstName, c.QueryParam("subject"), "preview")
	if err != nil {
		return releaseBroadcastError(err, "failed to render release email")
	}
	return c.JSON(http.StatusOK, map[string]string{
		"version": entry.Version,
		"subject": msg.Subject,
		"html":    msg.HTMLBody,
	})
}

// SendReleaseBroadcastTest sends the release email to the requesting admin
// only. Nothing is recorded, so the admin still gets the real broadcast.
func (h *Handlers) SendReleaseBroadcastTest(c echo.Context) error {
	if h.email == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "email service is disabled")
	}
	var req ReleaseBroadcastRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	ctx := c.Request().Context()
	user, err := h.services.User.GetByID(ctx, middleware.GetUserIDFromContext(c))
	if err != nil || user == nil {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not found")
	}
	id, msg, err := h.email.SendReleaseTest(ctx, req.Version, user.ID, user.Email, user.Name, req.Subject)
	if err != nil {
		return releaseBroadcastError(err, "failed to send release test email")
	}
	return c.JSON(http.StatusOK, map[string]any{
		"to":        user.Email,
		"subject":   msg.Subject,
		"messageId": id,
		"dryRun":    h.cfg.Email.DryRun,
	})
}

// SendReleaseBroadcast starts sending the release email to every eligible
// user in the background (202). Poll GET for progress. Dedup is per
// (user, version), so starting again after a failure resumes.
func (h *Handlers) SendReleaseBroadcast(c echo.Context) error {
	if h.email == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "email service is disabled")
	}
	var req ReleaseBroadcastRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	if strings.TrimSpace(req.Version) == "" {
		// Sending is never implicit: the version must be named.
		return echo.NewHTTPError(http.StatusBadRequest, "version is required")
	}
	run, err := h.email.StartReleaseBroadcast(req.Version, req.Subject)
	if err != nil {
		return releaseBroadcastError(err, "failed to start release broadcast")
	}
	log.Info().Str("version", run.Version).Str("admin", middleware.GetUserIDFromContext(c)).
		Msg("release broadcast started")
	return c.JSON(http.StatusAccepted, run)
}
