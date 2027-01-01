package handler_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"budgero-server/internal/adapter/driving/http/handler"
	appmw "budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/testkit"

	"github.com/labstack/echo/v4"
)

// statusIDs are the user and space of the last statusServer.
var statusIDs struct{ user, space string }

func statusServer(t *testing.T, token string, selfHost bool) (e *echo.Echo, addPending func(id, createdAt string)) {
	t.Helper()
	sqlDB, queries, services, cfg := testkit.NewTestServices(t, selfHost)
	cfg.Status.Token = token
	cfg.Database.Path = t.TempDir() + "/budgero.db"
	ops := appmw.NewOpsWindow()
	h := handler.NewHandlers(services, nil, handler.Options{Config: cfg, SelfHost: selfHost})
	h.SetOpsWindow(ops)
	e = echo.New()
	e.Use(appmw.OpsStats(ops))
	e.GET("/api/v1/internal/status", h.GetInternalStatus)
	e.POST("/api/v1/database/blob", func(c echo.Context) error {
		c.Set("user_id", c.Request().Header.Get(testUserHeader))
		return h.PostDatabaseBlob(c)
	})
	e.GET("/api/v1/profile", func(echo.Context) error {
		return echo.NewHTTPError(http.StatusUnauthorized, "missing authorization header")
	})

	user := testkit.SeedUser(t, queries, "status-owner@example.com")
	space := testkit.SeedSpace(t, sqlDB, queries, user, "Status Space")
	statusIDs.user, statusIDs.space = user, space
	addPending = func(id, createdAt string) {
		t.Helper()
		if _, err := sqlDB.Exec(`INSERT INTO push_queue (id, user_id, space_id, encrypted_payload, status, created_at)
			VALUES (?, ?, ?, 'x', 'pending', ?)`, id, user, space, createdAt); err != nil {
			t.Fatal(err)
		}
	}
	return e, addPending
}

func getStatus(e *echo.Echo, auth string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/api/v1/internal/status", http.NoBody)
	if auth != "" {
		req.Header.Set(echo.HeaderAuthorization, auth)
	}
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func TestInternalStatus_HiddenWithoutToken(t *testing.T) {
	e, _ := statusServer(t, "", false)
	if rec := getStatus(e, "Bearer anything"); rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404 when STATUS_API_TOKEN is unset", rec.Code)
	}
}

func TestInternalStatus_RejectsWrongToken(t *testing.T) {
	e, _ := statusServer(t, "s3cret-status-token", false)
	for _, auth := range []string{"", "Bearer wrong", "s3cret-status-token"} {
		if rec := getStatus(e, auth); rec.Code != http.StatusUnauthorized {
			t.Fatalf("auth %q: status = %d, want 401", auth, rec.Code)
		}
	}
}

func TestInternalStatus_ReportsNumbers(t *testing.T) {
	e, addPending := statusServer(t, "s3cret-status-token", false)
	oldest := time.Now().UTC().Add(-2 * time.Hour).Format("2006-01-02 15:04:05")
	addPending("p1", oldest)
	addPending("p2", time.Now().UTC().Format("2006-01-02 15:04:05"))

	for i := 0; i < 3; i++ {
		e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/v1/profile", http.NoBody))
	}

	rec := getStatus(e, "Bearer s3cret-status-token")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("Cache-Control = %q", rec.Header().Get("Cache-Control"))
	}
	var got handler.InternalStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Database.OK {
		t.Fatal("db.ok = false")
	}
	if got.PushQueue == nil || got.PushQueue.Pending != 2 || got.PushQueue.OldestAgeSeconds == nil {
		t.Fatalf("push_queue = %+v", got.PushQueue)
	}
	if age := *got.PushQueue.OldestAgeSeconds; age < 7100 || age > 7300 {
		t.Fatalf("oldest_age_s = %d, want about 7200", age)
	}
	if got.Requests15m == nil || got.Requests15m.UnauthorizedNoToken != 3 || got.Requests15m.Requests != 3 {
		t.Fatalf("requests_15m = %+v (the status call itself must not count)", got.Requests15m)
	}
	if got.Disk == nil || got.Disk.FreeBytes == 0 {
		t.Fatalf("disk = %+v", got.Disk)
	}
	// Cloud build whose sync loop was never started: no provider sync section.
	if got.ProviderSync != nil {
		t.Fatalf("provider_sync = %+v, want nil before the loop starts", got.ProviderSync)
	}
}

func TestInternalStatus_EmptyQueue(t *testing.T) {
	e, _ := statusServer(t, "s3cret-status-token", true)
	rec := getStatus(e, "Bearer s3cret-status-token")
	var got handler.InternalStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.PushQueue == nil || got.PushQueue.Pending != 0 || got.PushQueue.OldestAgeSeconds != nil {
		t.Fatalf("push_queue = %+v", got.PushQueue)
	}
}

func TestInternalStatus_CountsRefusedOldSnapshots(t *testing.T) {
	e, _ := statusServer(t, "s3cret-status-token", false)
	user, space := statusIDs.user, statusIDs.space
	for _, upload := range [][2]string{{"0", "40"}, {"1", "37"}, {"1", "41"}} {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/database/blob?space_id="+space, strings.NewReader("copy"))
		req.Header.Set(testUserHeader, user)
		req.Header.Set("X-Database-Version", upload[0])
		req.Header.Set("X-Mutation-Version", upload[1])
		req.Header.Set("X-Out-Of-Band", "1")
		e.ServeHTTP(httptest.NewRecorder(), req)
	}
	var got handler.InternalStatus
	if err := json.Unmarshal(getStatus(e, "Bearer s3cret-status-token").Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if r := got.Requests60m; r.SnapshotUploadsOK != 2 || r.SnapshotsRefusedOld != 1 || r.SnapshotsWentBack != 0 {
		t.Fatalf("requests_60m = %+v", r)
	}
}
