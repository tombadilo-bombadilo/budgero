package handler

import (
	"context"
	"crypto/subtle"
	"net/http"
	"path/filepath"
	"time"

	"budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/appmeta"
	"budgero-server/internal/pkg/diskfree"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// InternalStatus is the body of GET /api/v1/internal/status: numbers an
// uptime monitor (Kener) turns into up / degraded / down. Aggregates only,
// nothing about any user or budget.
type InternalStatus struct {
	Version         string                  `json:"version"`
	UptimeSeconds   int64                   `json:"uptime_s"`
	Database        InternalStatusDB        `json:"db"`
	PushQueue       *InternalStatusPush     `json:"push_queue"`
	Requests15m     *middleware.OpsCounters `json:"requests_15m"`
	Requests60m     *middleware.OpsCounters `json:"requests_60m"`
	SyncConnections int64                   `json:"sync_connections"`
	ProviderSync    *InternalStatusSync     `json:"provider_sync"`
	Disk            *InternalStatusDisk     `json:"disk"`
}

// InternalStatusDB says whether a read query worked and how long it took.
type InternalStatusDB struct {
	OK bool  `json:"ok"`
	Ms int64 `json:"ms"`
}

// InternalStatusPush is the pending Push API queue across all users.
type InternalStatusPush struct {
	Pending int64 `json:"pending"`
	// OldestAgeSeconds is nil when nothing is pending.
	OldestAgeSeconds *int64 `json:"oldest_age_s"`
}

// InternalStatusSync describes the hourly Clerk / Lemon Squeezy sync loop.
type InternalStatusSync struct {
	// LastSuccessAgeSeconds is nil until a cycle has succeeded since start.
	LastSuccessAgeSeconds *int64 `json:"last_success_age_s"`
	LastOK                bool   `json:"last_ok"`
	// RunningSeconds is how long the loop has run in this process; its first
	// cycle comes one interval after start.
	RunningSeconds int64 `json:"running_s"`
}

// InternalStatusDisk is the file system holding the database.
type InternalStatusDisk struct {
	FreeBytes   uint64  `json:"free_bytes"`
	FreePercent float64 `json:"free_pct"`
}

// GetInternalStatus serves the operational numbers to a monitor holding
// STATUS_API_TOKEN as a Bearer token. Without a configured token the route
// answers 404, as if it did not exist.
func (h *Handlers) GetInternalStatus(c echo.Context) error {
	token := ""
	if h.cfg != nil {
		token = h.cfg.Status.Token
	}
	if token == "" {
		return echo.ErrNotFound
	}
	got := c.Request().Header.Get(echo.HeaderAuthorization)
	if subtle.ConstantTimeCompare([]byte(got), []byte("Bearer "+token)) != 1 {
		return echo.NewHTTPError(http.StatusUnauthorized, "invalid status token")
	}

	now := time.Now()
	ctx, cancel := context.WithTimeout(c.Request().Context(), 5*time.Second)
	defer cancel()

	status := InternalStatus{
		Version:       appmeta.BuildVersion(),
		UptimeSeconds: int64(now.Sub(h.startedAt).Seconds()),
	}

	// The push backlog query doubles as the database check.
	if h.services != nil && h.services.Push != nil {
		start := time.Now()
		backlog, err := h.services.Push.Backlog(ctx)
		status.Database.Ms = time.Since(start).Milliseconds()
		if err != nil {
			log.Warn().Err(err).Msg("Internal status: push backlog query failed")
		} else {
			status.Database.OK = true
			push := &InternalStatusPush{Pending: backlog.Pending}
			if backlog.Oldest != nil {
				age := int64(now.Sub(*backlog.Oldest).Seconds())
				push.OldestAgeSeconds = &age
			}
			status.PushQueue = push
		}
	}

	if h.ops != nil {
		last15, last60 := h.ops.Sum(15), h.ops.Sum(60)
		status.Requests15m, status.Requests60m = &last15, &last60
	}
	if h.syncHub != nil {
		status.SyncConnections = h.syncHub.ConnectionCount()
	}
	if !h.selfHostMode {
		started, _, lastSuccess, lastOK := h.providerSync.snapshot()
		if !started.IsZero() {
			ps := &InternalStatusSync{LastOK: lastOK, RunningSeconds: int64(now.Sub(started).Seconds())}
			if !lastSuccess.IsZero() {
				age := int64(now.Sub(lastSuccess).Seconds())
				ps.LastSuccessAgeSeconds = &age
			}
			status.ProviderSync = ps
		}
	}
	if h.cfg != nil && h.cfg.Database.Path != "" {
		if usage, err := diskfree.Of(filepath.Dir(h.cfg.Database.Path)); err == nil {
			status.Disk = &InternalStatusDisk{FreeBytes: usage.FreeBytes, FreePercent: usage.FreePercent()}
		}
	}

	c.Response().Header().Set("Cache-Control", "no-store")
	return c.JSON(http.StatusOK, status)
}
