package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"budgero-server/internal/adapter/driving/http/middleware"

	"github.com/labstack/echo/v4"
)

func TestBehindSessions_Expire(t *testing.T) {
	now := time.Date(2027, 1, 1, 9, 0, 0, 0, time.UTC)
	b := behindSessions{now: func() time.Time { return now }}
	b.mark("a")
	now = now.Add(behindSessionTTL - time.Second)
	if !b.marked("a") || b.marked("b") {
		t.Fatal("want only a marked")
	}
	now = now.Add(time.Second)
	if b.marked("a") {
		t.Fatal("a is still marked")
	}
	b.mark("b")
	if len(b.until) != 1 {
		t.Fatalf("expired entries kept: %d", len(b.until))
	}
}

// The guard makes an accepted older snapshot impossible, so the alarm behind
// it is checked directly.
func TestCheckSnapshotWentBack_CountsOnlyOlder(t *testing.T) {
	ops := middleware.NewOpsWindow()
	h := &Handlers{ops: ops}
	c := echo.New().NewContext(httptest.NewRequest(http.MethodPost, "/", http.NoBody), httptest.NewRecorder())

	h.checkSnapshotWentBack(c, "s", 40, 40, 2)
	h.checkSnapshotWentBack(c, "s", 40, 41, 3)
	if got := ops.Sum(15).SnapshotsWentBack; got != 0 {
		t.Fatalf("counted %d for snapshots that are not older", got)
	}
	h.checkSnapshotWentBack(c, "s", 40, 37, 4)
	if got := ops.Sum(15).SnapshotsWentBack; got != 1 {
		t.Fatalf("counted %d, want 1", got)
	}
}
