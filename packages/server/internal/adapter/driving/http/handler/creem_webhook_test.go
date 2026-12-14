package handler_test

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"budgero-server/internal/adapter/driven/creem"
	"budgero-server/internal/adapter/driving/http/handler"
	"budgero-server/internal/testkit"

	"github.com/labstack/echo/v4"
)

const (
	statusCancelled = "cancelled"
	statusActive    = "active"
)

const testCreemSecret = "whsec_creem_test" //nolint:gosec // G101: test-only HMAC key

// fakeCreem serves GET /v1/subscriptions?subscription_id=… from a map.
type fakeCreem struct {
	mu   sync.Mutex
	subs map[string]string
}

func (f *fakeCreem) set(id, body string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.subs[id] = body
}

func (f *fakeCreem) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, ok := f.subs[r.URL.Query().Get("subscription_id")]
	if r.URL.Path != "/v1/subscriptions" || !ok {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"status":404,"message":["Subscription not found"]}`))
		return
	}
	_, _ = w.Write([]byte(body))
}

func setupCreemWebhook(t *testing.T) (*handler.Handlers, *echo.Echo, *testkit.TestContext, *fakeCreem) {
	t.Helper()
	fake := &fakeCreem{subs: map[string]string{}}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)

	sqlDB, queries, services, cfg := testkit.NewTestServices(t, false)
	cfg.Creem.APIKey = "creem_test_key"
	cfg.Creem.APIBaseURL = srv.URL
	cfg.Creem.WebhookSecret = testCreemSecret
	cfg.LemonSqueezy.WebhookSecret = testWebhookSecret
	h := handler.NewHandlers(services, nil, handler.Options{Config: cfg})
	return h, echo.New(), &testkit.TestContext{DB: sqlDB, Queries: queries}, fake
}

func deliverCreem(h *handler.Handlers, e *echo.Echo, body string) (*httptest.ResponseRecorder, error) {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/webhooks/creem", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("creem-signature", creem.SignPayload(testCreemSecret, []byte(body)))
	rec := httptest.NewRecorder()
	return rec, h.HandleCreemWebhook(e.NewContext(req, rec))
}

func creemSub(id, userID, status, extra string) string {
	meta := `{}`
	if userID != "" {
		meta = `{"user_id":"` + userID + `"}`
	}
	return `{"id":"` + id + `","status":"` + status + `","customer":"cust_1","metadata":` + meta + `,` +
		`"product":{"id":"prod_yearly","billing_period":"every-year","price":3500,"currency":"USD"},` +
		`"current_period_start_date":"2030-01-01T00:00:00.000Z","current_period_end_date":"2031-01-01T00:00:00.000Z",` +
		`"created_at":"2030-01-01T00:00:00.000Z"` + extra + `}`
}

func creemEvent(eventType, object string) string {
	return `{"id":"evt_1","eventType":"` + eventType + `","created_at":1893456000000,"object":` + object + `}`
}

func TestCreemWebhook_SignatureRequired(t *testing.T) {
	h, e, _, _ := setupCreemWebhook(t)
	body := creemEvent("subscription.active", creemSub("sub_1", "u", "active", ""))

	req := httptest.NewRequest(http.MethodPost, "/api/v1/webhooks/creem", strings.NewReader(body))
	rec := httptest.NewRecorder()
	requireHTTPStatus(t, h.HandleCreemWebhook(e.NewContext(req, rec)), http.StatusUnauthorized)

	req = httptest.NewRequest(http.MethodPost, "/api/v1/webhooks/creem", strings.NewReader(body))
	req.Header.Set("creem-signature", creem.SignPayload("wrong", []byte(body)))
	rec = httptest.NewRecorder()
	requireHTTPStatus(t, h.HandleCreemWebhook(e.NewContext(req, rec)), http.StatusUnauthorized)
}

func TestCreemWebhook_LifecycleWritesCurrentState(t *testing.T) {
	h, e, tc, fake := setupCreemWebhook(t)
	userID := testkit.SeedUser(t, tc.Queries, "creem-life@example.com")
	send := func(eventType, object string) {
		t.Helper()
		rec, err := deliverCreem(h, e, creemEvent(eventType, object))
		if err != nil || rec.Code != http.StatusOK {
			t.Fatalf("%s: err=%v", eventType, err)
		}
	}

	// checkout.completed carries the user in checkout metadata; the
	// subscription itself is re-read from the API.
	active := creemSub("sub_1", "", "active", `,"next_transaction_date":"2031-01-01T00:00:00.000Z"`)
	fake.set("sub_1", active)
	send("checkout.completed", `{"id":"ch_1","status":"completed","metadata":{"user_id":"`+userID+`"},"customer":"cust_1","subscription":"sub_1"}`)
	got := readProviderUser(t, tc.DB, userID)
	if got.status != statusActive || got.subID != "sub_1" || got.customerID != "cust_1" ||
		got.variantID != "prod_yearly" || got.provider != "creem" {
		t.Fatalf("after checkout.completed: %+v", got)
	}

	sched := creemSub("sub_1", userID, "scheduled_cancel", "")
	fake.set("sub_1", sched)
	send("subscription.scheduled_cancel", sched)
	if got = readProviderUser(t, tc.DB, userID); got.status != statusCancelled || !got.endsAt.Valid || got.endsAt.Time.Year() != 2031 {
		t.Fatalf("after scheduled cancel: %+v", got)
	}

	// A stale "active" payload must not undo the cancel.
	send("subscription.active", active)
	if got = readProviderUser(t, tc.DB, userID); got.status != statusCancelled {
		t.Fatalf("stale payload applied: %+v", got)
	}

	ended := creemSub("sub_1", userID, "canceled", `,"canceled_at":"2031-01-01T00:00:00.000Z"`)
	fake.set("sub_1", ended)
	send("subscription.canceled", ended)
	if got = readProviderUser(t, tc.DB, userID); got.status != "expired" {
		t.Fatalf("after canceled: %+v", got)
	}
}

func TestCreemWebhook_UnknownUserRetries(t *testing.T) {
	h, e, _, fake := setupCreemWebhook(t)
	sub := creemSub("sub_x", "missing-user", "active", "")
	fake.set("sub_x", sub)
	_, err := deliverCreem(h, e, creemEvent("subscription.active", sub))
	requireHTTPStatus(t, err, http.StatusInternalServerError)
}

// The cancel sent while deleting an account triggers events for a user who is
// gone by the time they arrive. They must not be retried.
func TestWebhooks_EndedSubscriptionOfDeletedUserAcknowledged(t *testing.T) {
	h, e, _, fake := setupCreemWebhook(t)
	sub := creemSub("sub_x", "missing-user", "scheduled_cancel", "")
	fake.set("sub_x", sub)
	if rec, err := deliverCreem(h, e, creemEvent("subscription.scheduled_cancel", sub)); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("Creem event should be acknowledged: err=%v", err)
	}

	ls := `{"meta":{"event_name":"subscription_cancelled","custom_data":{"user_id":"missing-user"}},` +
		`"data":{"id":"123","type":"subscriptions","attributes":{"status":"cancelled","customer_id":42,"variant_id":7}}}`
	if rec, err := deliverWebhook(h, e, ls, signWebhook(ls)); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("LS event should be acknowledged: err=%v", err)
	}
}

// After a user moves to Creem, late Lemon Squeezy events are ignored.
func TestLemonSqueezyWebhook_IgnoredForCreemUser(t *testing.T) {
	h, e, tc, fake := setupCreemWebhook(t)
	userID := testkit.SeedUser(t, tc.Queries, "moved-creem@example.com")
	live := creemSub("sub_c", userID, "active", "")
	fake.set("sub_c", live)
	if _, err := deliverCreem(h, e, creemEvent("subscription.active", live)); err != nil {
		t.Fatal(err)
	}

	ls := `{"meta":{"event_name":"subscription_expired","custom_data":{"user_id":"` + userID + `"}},` +
		`"data":{"id":"123","type":"subscriptions","attributes":{"status":"expired","customer_id":42,"variant_id":7}}}`
	rec, err := deliverWebhook(h, e, ls, signWebhook(ls))
	if err != nil || rec.Code != http.StatusOK {
		t.Fatalf("LS event should be acknowledged: err=%v", err)
	}
	if got := readProviderUser(t, tc.DB, userID); got.status != statusActive || got.provider != "creem" {
		t.Fatalf("LS event touched Creem user: %+v", got)
	}
}

type providerUserRow struct {
	status, subID, customerID, variantID, provider string
	endsAt                                         sql.NullTime
}

func readProviderUser(t *testing.T, db *sql.DB, userID string) providerUserRow {
	t.Helper()
	var r providerUserRow
	var sub, cust, variant sql.NullString
	if err := db.QueryRowContext(context.Background(),
		`SELECT subscription_status, subscription_id, customer_id, variant_id, payment_provider, subscription_ends_at
		 FROM users WHERE id = ?`, userID,
	).Scan(&r.status, &sub, &cust, &variant, &r.provider, &r.endsAt); err != nil {
		t.Fatalf("read user: %v", err)
	}
	r.subID, r.customerID, r.variantID = sub.String, cust.String, variant.String
	return r
}
