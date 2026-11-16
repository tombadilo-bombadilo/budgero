package handler_test

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"budgero-server/internal/adapter/driven/polar"
	"budgero-server/internal/adapter/driving/http/handler"
	"budgero-server/internal/testkit"

	"github.com/labstack/echo/v4"
)

const testPolarSecret = "polar_whs_test" //nolint:gosec // G101: test-only HMAC key

type fakePolar struct {
	mu   sync.Mutex
	subs map[string]string
}

func (f *fakePolar) set(id, body string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.subs[id] = body
}

func (f *fakePolar) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, ok := f.subs[strings.TrimPrefix(r.URL.Path, "/v1/subscriptions/")]
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":"ResourceNotFound"}`))
		return
	}
	_, _ = w.Write([]byte(body))
}

func setupPolarWebhook(t *testing.T) (*handler.Handlers, *echo.Echo, *testkit.TestContext, *fakePolar) {
	t.Helper()
	fake := &fakePolar{subs: map[string]string{}}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)
	sqlDB, queries, services, cfg := testkit.NewTestServices(t, false)
	cfg.Polar.AccessToken = "polar_oat_test"
	cfg.Polar.APIBaseURL = srv.URL
	cfg.Polar.WebhookSecret = testPolarSecret
	cfg.Polar.Environment = "sandbox"
	h := handler.NewHandlers(services, nil, handler.Options{Config: cfg})
	return h, echo.New(), &testkit.TestContext{DB: sqlDB, Queries: queries}, fake
}

func deliverPolar(h *handler.Handlers, e *echo.Echo, body string, signed bool) (*httptest.ResponseRecorder, error) {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/webhooks/polar", strings.NewReader(body))
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	req.Header.Set("webhook-id", "msg_1")
	req.Header.Set("webhook-timestamp", ts)
	if signed {
		req.Header.Set("webhook-signature", "v1,"+polar.SignPayload(testPolarSecret, "msg_1", ts, []byte(body)))
	}
	rec := httptest.NewRecorder()
	return rec, h.HandlePolarWebhook(e.NewContext(req, rec))
}

func polarSub(id, status, extra string) string {
	return `{"id":"` + id + `","status":"` + status + `","customer_id":"cus_1","product_id":"prod_y","recurring_interval":"year",` +
		`"current_period_start":"2030-01-01T00:00:00Z","current_period_end":"2031-01-01T00:00:00Z","metadata":{}` + extra + `}`
}

func TestPolarWebhook_Lifecycle(t *testing.T) {
	h, e, tc, fake := setupPolarWebhook(t)
	userID := testkit.SeedUser(t, tc.Queries, "polar-life@example.com")
	ext := `,"customer":{"id":"cus_1","external_id":"` + userID + `"}`

	_, err := deliverPolar(h, e, `{"type":"subscription.created","data":`+polarSub("s1", "active", ext)+`}`, false)
	requireHTTPStatus(t, err, http.StatusUnauthorized)

	send := func(eventType, sub string) {
		t.Helper()
		rec, err := deliverPolar(h, e, `{"type":"`+eventType+`","data":`+sub+`}`, true)
		if err != nil || rec.Code != http.StatusOK {
			t.Fatalf("%s: err=%v", eventType, err)
		}
	}
	active := polarSub("s1", "active", ext)
	fake.set("s1", active)
	send("subscription.created", active)
	if got := readPaddleUser(t, tc.DB, userID); got.status != statusActive || got.provider != "polar" || got.variantID != "prod_y" {
		t.Fatalf("after created: %+v", got)
	}
	cancel := polarSub("s1", "active", ext+`,"cancel_at_period_end":true,"ends_at":"2031-01-01T00:00:00Z"`)
	fake.set("s1", cancel)
	send("subscription.canceled", cancel)
	if got := readPaddleUser(t, tc.DB, userID); got.status != statusCancelled {
		t.Fatalf("after cancel at period end: %+v", got)
	}
	send("subscription.created", active) // stale payload: API says cancelled
	if got := readPaddleUser(t, tc.DB, userID); got.status != statusCancelled {
		t.Fatalf("stale payload applied: %+v", got)
	}
}
