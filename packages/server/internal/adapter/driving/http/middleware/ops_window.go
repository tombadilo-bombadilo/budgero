package middleware

import (
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/labstack/echo/v4"
)

// OpsCounters are request outcomes the internal status endpoint reports.
// They only count; nothing about the request (user, path values) is kept.
type OpsCounters struct {
	Requests     int64 `json:"requests"`
	ServerErrors int64 `json:"server_errors"`
	// UnauthorizedNoToken counts 401s for requests sent without an
	// Authorization header: an app that failed to attach its token
	// (2026-12-03: lost onboarding and heartbeat writes).
	UnauthorizedNoToken int64 `json:"unauthorized_no_token"`
	UnauthorizedOther   int64 `json:"unauthorized_other"`
	SnapshotUploadsOK   int64 `json:"snapshot_uploads_ok"`
	SnapshotUploadsFail int64 `json:"snapshot_uploads_failed"`
	// SnapshotsRefusedOld counts uploads refused because they were older than
	// the stored snapshot. SnapshotsWentBack counts the ones that replaced a
	// newer snapshot anyway: that loses changes and must stay 0.
	SnapshotsRefusedOld int64 `json:"snapshots_refused_old"`
	SnapshotsWentBack   int64 `json:"snapshots_went_back"`
}

func (c *OpsCounters) add(o OpsCounters) {
	c.Requests += o.Requests
	c.ServerErrors += o.ServerErrors
	c.UnauthorizedNoToken += o.UnauthorizedNoToken
	c.UnauthorizedOther += o.UnauthorizedOther
	c.SnapshotUploadsOK += o.SnapshotUploadsOK
	c.SnapshotUploadsFail += o.SnapshotUploadsFail
	c.SnapshotsRefusedOld += o.SnapshotsRefusedOld
	c.SnapshotsWentBack += o.SnapshotsWentBack
}

const opsWindowMinutes = 60

type opsBucket struct {
	minute int64
	c      OpsCounters
}

// OpsWindow keeps OpsCounters per minute for the last hour, in memory. A
// restart starts it empty; the status endpoint reports how long it has run.
type OpsWindow struct {
	mu      sync.Mutex
	buckets [opsWindowMinutes]opsBucket
	now     func() time.Time
}

// NewOpsWindow returns an empty window.
func NewOpsWindow() *OpsWindow {
	return &OpsWindow{now: time.Now}
}

func (w *OpsWindow) record(o OpsCounters) {
	minute := w.now().Unix() / 60
	w.mu.Lock()
	defer w.mu.Unlock()
	b := &w.buckets[minute%opsWindowMinutes]
	if b.minute != minute {
		*b = opsBucket{minute: minute}
	}
	b.c.add(o)
}

// SnapshotRefusedOld counts an upload refused for being older than the stored
// snapshot. Safe on a nil window.
func (w *OpsWindow) SnapshotRefusedOld() {
	if w != nil {
		w.record(OpsCounters{SnapshotsRefusedOld: 1})
	}
}

// SnapshotWentBack counts an upload that replaced a newer snapshot. Safe on a
// nil window.
func (w *OpsWindow) SnapshotWentBack() {
	if w != nil {
		w.record(OpsCounters{SnapshotsWentBack: 1})
	}
}

// Sum returns the counters of the last `minutes` minutes (1..60), the
// current minute included.
func (w *OpsWindow) Sum(minutes int) OpsCounters {
	if minutes < 1 {
		minutes = 1
	}
	if minutes > opsWindowMinutes {
		minutes = opsWindowMinutes
	}
	now := w.now().Unix() / 60
	w.mu.Lock()
	defer w.mu.Unlock()
	var total OpsCounters
	for i := range w.buckets {
		if b := &w.buckets[i]; b.minute > now-int64(minutes) && b.minute <= now {
			total.add(b.c)
		}
	}
	return total
}

// OpsStats feeds the window from every API request. Health checks, the status
// endpoint itself and long-lived sockets are not counted.
func OpsStats(w *OpsWindow) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			err := next(c)
			path := c.Path()
			if !strings.HasPrefix(c.Request().URL.Path, "/api/") || skipOpsRoute(path) {
				return err
			}
			status := responseStatus(c, err)
			o := OpsCounters{Requests: 1}
			switch {
			case status >= 500:
				o.ServerErrors = 1
			case status == http.StatusUnauthorized:
				if c.Request().Header.Get(echo.HeaderAuthorization) == "" {
					o.UnauthorizedNoToken = 1
				} else {
					o.UnauthorizedOther = 1
				}
			}
			if c.Request().Method == http.MethodPost && path == "/api/v1/database/blob" {
				if status >= 200 && status < 300 {
					o.SnapshotUploadsOK = 1
				} else if status != http.StatusConflict {
					// A 409 is the version check working, not a failed upload.
					o.SnapshotUploadsFail = 1
				}
			}
			w.record(o)
			return err
		}
	}
}

func skipOpsRoute(route string) bool {
	return strings.HasPrefix(route, "/api/v1/health") ||
		route == "/api/v1/internal/status" ||
		route == "/api/v1/ws/sync" ||
		strings.HasPrefix(route, "/api/v1/bank-relay/")
}
