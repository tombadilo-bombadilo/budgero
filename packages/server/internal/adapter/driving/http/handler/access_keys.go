package handler

import (
	"errors"
	"net/http"
	"time"

	"budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/domain"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

type createAccessKeyRequest struct {
	SpaceID          string `json:"spaceId"`
	Name             string `json:"name"`
	Rights           string `json:"rights"`
	AllowDestructive bool   `json:"allowDestructive"`
}

type createPairingRequest struct {
	LookupID    string `json:"lookupId"`
	Ciphertext  string `json:"ciphertext"`
	AccessKeyID string `json:"accessKeyId"`
}

// AccessKeyAuth returns the shared access key checker for the auth middleware.
func (h *Handlers) AccessKeyAuth() *middleware.AccessKeyAuth { return h.accessKeyAuth }

func accessKeyError(err error) error {
	switch {
	case errors.Is(err, domain.ErrAccessKeyInvalidInput):
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	case errors.Is(err, domain.ErrSpaceAccessDenied):
		return echo.NewHTTPError(http.StatusForbidden, "space access denied")
	case errors.Is(err, domain.ErrAccessKeyNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "access key not found")
	case errors.Is(err, domain.ErrPairingExists):
		return echo.NewHTTPError(http.StatusConflict, "pairing already exists")
	case errors.Is(err, domain.ErrPairingNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "pairing not found")
	default:
		return internalErr("access key request failed", err)
	}
}

// CreateAccessKey makes an access key for one of the user's spaces. The key
// string is in this answer only.
func (h *Handlers) CreateAccessKey(c echo.Context) error {
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}
	var req createAccessKeyRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	raw, key, err := h.services.AccessKey.Create(c.Request().Context(), userID, req.SpaceID, req.Name, req.Rights, req.AllowDestructive)
	if err != nil {
		return accessKeyError(err)
	}
	log.Info().Str("user_id", userID).Str("space_id", key.SpaceID).Str("access_key_id", key.ID).
		Str("rights", key.Rights).Msg("Access key created")
	c.Response().Header().Set("Cache-Control", "no-store")
	return c.JSON(http.StatusCreated, map[string]any{"key": raw, "accessKey": key})
}

// ListAccessKeys returns the user's keys in all spaces, newest first.
func (h *Handlers) ListAccessKeys(c echo.Context) error {
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}
	keys, err := h.services.AccessKey.List(c.Request().Context(), userID)
	if err != nil {
		return accessKeyError(err)
	}
	if keys == nil {
		keys = []domain.AccessKey{}
	}
	return c.JSON(http.StatusOK, map[string]any{"accessKeys": keys})
}

// RevokeAccessKey revokes one of the user's keys and closes its WebSockets.
func (h *Handlers) RevokeAccessKey(c echo.Context) error {
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}
	id := c.Param("id")
	if err := h.services.AccessKey.Revoke(c.Request().Context(), userID, id); err != nil {
		return accessKeyError(err)
	}
	closed := 0
	if h.syncHub != nil {
		closed = h.syncHub.CloseAccessKeyClients(id)
	}
	log.Info().Str("user_id", userID).Str("access_key_id", id).Int("closed_connections", closed).Msg("Access key revoked")
	return c.NoContent(http.StatusNoContent)
}

// GetAccessKeySelf lets a key check itself (key auth only).
func (h *Handlers) GetAccessKeySelf(c echo.Context) error {
	key := middleware.AccessKeyFromContext(c)
	if key == nil {
		return echo.NewHTTPError(http.StatusForbidden, "access key required")
	}
	return c.JSON(http.StatusOK, map[string]any{"accessKey": key, "userId": key.UserID})
}

// CreateAccessKeyPairing stores an encrypted pairing bundle for 10 minutes.
func (h *Handlers) CreateAccessKeyPairing(c echo.Context) error {
	userID := middleware.GetUserIDFromContext(c)
	if userID == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "user not authenticated")
	}
	var req createPairingRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	expiresAt, err := h.services.AccessKey.CreatePairing(c.Request().Context(), userID, req.LookupID, req.Ciphertext, req.AccessKeyID)
	if err != nil {
		return accessKeyError(err)
	}
	return c.JSON(http.StatusCreated, map[string]any{"expiresAt": expiresAt.UTC().Format(time.RFC3339)})
}

// GetAccessKeyPairing returns a pairing bundle once (public, rate limited per IP).
func (h *Handlers) GetAccessKeyPairing(c echo.Context) error {
	if !h.pairingLimiter.Allow(middleware.ClientIP(c, !h.selfHostMode)) {
		return c.JSON(http.StatusTooManyRequests, map[string]string{"error": "rate_limited"})
	}
	ciphertext, err := h.services.AccessKey.ConsumePairing(c.Request().Context(), c.Param("lookupId"))
	if err != nil {
		return accessKeyError(err)
	}
	c.Response().Header().Set("Cache-Control", "no-store")
	return c.JSON(http.StatusOK, map[string]string{"ciphertext": ciphertext})
}
