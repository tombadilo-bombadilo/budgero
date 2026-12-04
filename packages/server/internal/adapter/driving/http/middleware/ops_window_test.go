package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
)

func opsServer(w *OpsWindow) *echo.Echo {
	e := echo.New()
	e.Use(OpsStats(w))
	status := func(code int) echo.HandlerFunc {
		return func(c echo.Context) error { return c.NoContent(code) }
	}
	e.GET("/api/v1/profile", status(http.StatusOK))
	e.GET("/api/v1/push/queue", func(echo.Context) error {
		return echo.NewHTTPError(http.StatusUnauthorized, "missing authorization header")
	})
	e.GET("/api/v1/boom", status(http.StatusInternalServerError))
	e.POST("/api/v1/database/blob", func(c echo.Context) error {
		return c.NoContent(map[string]int{"ok": 200, "conflict": 409, "bad": 400}[c.QueryParam("r")])
	})
	e.GET("/api/v1/health", status(http.StatusOK))
	e.GET("/api/v1/internal/status", status(http.StatusOK))
	return e
}

func hit(e *echo.Echo, method, target, auth string) {
	req := httptest.NewRequest(method, target, http.NoBody)
	if auth != "" {
		req.Header.Set(echo.HeaderAuthorization, auth)
	}
	e.ServeHTTP(httptest.NewRecorder(), req)
}

func TestOpsStats_CountsOutcomes(t *testing.T) {
	w := NewOpsWindow()
	e := opsServer(w)

	hit(e, http.MethodGet, "/api/v1/profile", "Bearer x")
	hit(e, http.MethodGet, "/api/v1/push/queue", "")         // no token sent
	hit(e, http.MethodGet, "/api/v1/push/queue", "Bearer x") // token refused
	hit(e, http.MethodGet, "/api/v1/boom", "Bearer x")
	hit(e, http.MethodPost, "/api/v1/database/blob?r=ok", "Bearer x")
	hit(e, http.MethodPost, "/api/v1/database/blob?r=bad", "Bearer x")
	hit(e, http.MethodPost, "/api/v1/database/blob?r=conflict", "Bearer x")
	hit(e, http.MethodGet, "/api/v1/health", "")
	hit(e, http.MethodGet, "/api/v1/internal/status", "")

	got := w.Sum(15)
	want := OpsCounters{
		Requests: 7, ServerErrors: 1, UnauthorizedNoToken: 1, UnauthorizedOther: 1,
		SnapshotUploadsOK: 1, SnapshotUploadsFail: 1,
	}
	if got != want {
		t.Fatalf("Sum(15) = %+v, want %+v", got, want)
	}
}

func TestOpsWindow_ForgetsOldMinutes(t *testing.T) {
	now := time.Date(2026, 12, 4, 10, 0, 30, 0, time.UTC)
	w := &OpsWindow{now: func() time.Time { return now }}

	w.record(OpsCounters{Requests: 5})
	now = now.Add(20 * time.Minute)
	w.record(OpsCounters{Requests: 2})

	if got := w.Sum(15).Requests; got != 2 {
		t.Fatalf("last 15 min = %d, want 2", got)
	}
	if got := w.Sum(60).Requests; got != 7 {
		t.Fatalf("last 60 min = %d, want 7", got)
	}
	// A bucket reused an hour later starts from zero.
	now = now.Add(40 * time.Minute)
	w.record(OpsCounters{Requests: 1})
	if got := w.Sum(60).Requests; got != 3 {
		t.Fatalf("after an hour = %d, want 3 (2 + 1; the first 5 expired)", got)
	}
}
