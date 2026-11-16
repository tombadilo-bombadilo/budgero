package handler_test

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"budgero-server/internal/adapter/driven/paddle"
	"budgero-server/internal/adapter/driving/http/handler"
	"budgero-server/internal/testkit"

	"github.com/labstack/echo/v4"
)

const statusActive = "active"

const testPaddleSecret = "pdl_ntfset_test" //nolint:gosec // G101: test-only HMAC key

// fakePaddle serves GET /subscriptions/{id} from a map, so tests control the
// "current" state the webhook handler re-reads.
type fakePaddle struct {
	mu   sync.Mutex
	subs map[string]string
}

func (f *fakePaddle) set(id, body string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.subs[id] = body
}

func (f *fakePaddle) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	id := strings.TrimPrefix(r.URL.Path, "/subscriptions/")
	body, ok := f.subs[id]
	if r.Method != http.MethodGet || !ok {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":{"code":"not_found","detail":"no such entity"}}`))
		return
	}
	_, _ = w.Write([]byte(`{"data":` + body + `}`))
}

func setupPaddleWebhook(t *testing.T) (*handler.Handlers, *echo.Echo, *testkit.TestContext, *fakePaddle) {
	t.Helper()
	fake := &fakePaddle{subs: map[string]string{}}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)

	sqlDB, queries, services, cfg := testkit.NewTestServices(t, false)
	cfg.Paddle.APIKey = "test-key"
	cfg.Paddle.APIBaseURL = srv.URL
	cfg.Paddle.WebhookSecret = testPaddleSecret
	cfg.Paddle.Environment = "sandbox"
	cfg.LemonSqueezy.WebhookSecret = testWebhookSecret
	h := handler.NewHandlers(services, nil, handler.Options{Config: cfg})
	return h, echo.New(), &testkit.TestContext{DB: sqlDB, Queries: queries}, fake
}

func deliverPaddle(h *handler.Handlers, e *echo.Echo, body, signature string) (*httptest.ResponseRecorder, error) {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/webhooks/paddle", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Paddle-Signature", signature)
	rec := httptest.NewRecorder()
	return rec, h.HandlePaddleWebhook(e.NewContext(req, rec))
}

func paddleSub(id, userID, status, extra string) string {
	custom := `null`
	if userID != "" {
		custom = `{"user_id":"` + userID + `"}`
	}
	return `{"id":"` + id + `","status":"` + status + `","customer_id":"ctm_1","custom_data":` + custom + `,` +
		`"billing_cycle":{"interval":"year","frequency":1},` +
		`"current_billing_period":{"starts_at":"2030-01-01T00:00:00Z","ends_at":"2031-01-01T00:00:00Z"},` +
		`"items":[{"price":{"id":"pri_yearly","billing_cycle":{"interval":"year","frequency":1},"unit_price":{"amount":"3500","currency_code":"USD"}}}]` +
		extra + `}`
}

func paddleEvent(eventType, data string) string {
	return `{"event_id":"evt_1","event_type":"` + eventType + `","occurred_at":"2030-01-01T00:00:00Z","data":` + data + `}`
}

type paddleUserRow struct {
	status, subID, customerID, variantID, provider string
	endsAt                                         sql.NullTime
}

func readPaddleUser(t *testing.T, db *sql.DB, userID string) paddleUserRow {
	t.Helper()
	var r paddleUserRow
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

func TestPaddleWebhook_SignatureRequired(t *testing.T) {
	h, e, _, _ := setupPaddleWebhook(t)
	body := paddleEvent("subscription.created", paddleSub("sub_1", "u", "active", ""))

	_, err := deliverPaddle(h, e, body, "")
	requireHTTPStatus(t, err, http.StatusUnauthorized)
	_, err = deliverPaddle(h, e, body, paddle.SignPayload("wrong", []byte(body), time.Now()))
	requireHTTPStatus(t, err, http.StatusUnauthorized)
	_, err = deliverPaddle(h, e, body, paddle.SignPayload(testPaddleSecret, []byte(body), time.Now().Add(-time.Hour)))
	requireHTTPStatus(t, err, http.StatusUnauthorized)
}

func TestPaddleWebhook_LifecycleWritesCurrentState(t *testing.T) {
	h, e, tc, fake := setupPaddleWebhook(t)
	userID := testkit.SeedUser(t, tc.Queries, "paddle-life@example.com")
	send := func(eventType, payload string) {
		t.Helper()
		body := paddleEvent(eventType, payload)
		rec, err := deliverPaddle(h, e, body, paddle.SignPayload(testPaddleSecret, []byte(body), time.Now()))
		if err != nil || rec.Code != http.StatusOK {
			t.Fatalf("%s: err=%v code=%d", eventType, err, rec.Code)
		}
	}

	active := paddleSub("sub_1", userID, "active", `,"next_billed_at":"2031-01-01T00:00:00Z"`)
	fake.set("sub_1", active)
	send("subscription.created", active)
	got := readPaddleUser(t, tc.DB, userID)
	if got.status != statusActive || got.subID != "sub_1" || got.customerID != "ctm_1" ||
		got.variantID != "pri_yearly" || got.provider != "paddle" {
		t.Fatalf("after created: %+v", got)
	}

	// Scheduled cancel → cancelled with access until the period ends.
	cancel := paddleSub("sub_1", userID, "active",
		`,"next_billed_at":null,"scheduled_change":{"action":"cancel","effective_at":"2031-01-01T00:00:00Z"}`)
	fake.set("sub_1", cancel)
	send("subscription.updated", cancel)
	got = readPaddleUser(t, tc.DB, userID)
	if got.status != "cancelled" || !got.endsAt.Valid || got.endsAt.Time.Year() != 2031 {
		t.Fatalf("after scheduled cancel: %+v", got)
	}

	// A late, out-of-order "created" payload must not undo the cancel: the
	// handler writes what the API says now.
	send("subscription.created", active)
	if got = readPaddleUser(t, tc.DB, userID); got.status != "cancelled" {
		t.Fatalf("stale payload applied: %+v", got)
	}

	ended := paddleSub("sub_1", userID, "canceled", `,"canceled_at":"2031-01-01T00:00:00Z"`)
	fake.set("sub_1", ended)
	send("subscription.canceled", ended)
	if got = readPaddleUser(t, tc.DB, userID); got.status != "expired" {
		t.Fatalf("after canceled: %+v", got)
	}
}

func TestPaddleWebhook_UnknownUserRetries(t *testing.T) {
	h, e, _, fake := setupPaddleWebhook(t)
	sub := paddleSub("sub_x", "missing-user", "active", "")
	fake.set("sub_x", sub)
	body := paddleEvent("subscription.created", sub)
	_, err := deliverPaddle(h, e, body, paddle.SignPayload(testPaddleSecret, []byte(body), time.Now()))
	requireHTTPStatus(t, err, http.StatusInternalServerError)
}

// A user's old, ended Paddle subscription must not overwrite a newer live one.
func TestPaddleWebhook_OldSubscriptionDoesNotOverwriteLiveOne(t *testing.T) {
	h, e, tc, fake := setupPaddleWebhook(t)
	userID := testkit.SeedUser(t, tc.Queries, "paddle-two@example.com")

	live := paddleSub("sub_new", userID, "active", `,"next_billed_at":"2031-01-01T00:00:00Z"`)
	fake.set("sub_new", live)
	body := paddleEvent("subscription.created", live)
	if _, err := deliverPaddle(h, e, body, paddle.SignPayload(testPaddleSecret, []byte(body), time.Now())); err != nil {
		t.Fatal(err)
	}

	old := paddleSub("sub_old", userID, "canceled", `,"canceled_at":"2030-06-01T00:00:00Z"`)
	fake.set("sub_old", old)
	body = paddleEvent("subscription.canceled", old)
	rec, err := deliverPaddle(h, e, body, paddle.SignPayload(testPaddleSecret, []byte(body), time.Now()))
	if err != nil || rec.Code != http.StatusOK {
		t.Fatalf("old event should be acknowledged: err=%v", err)
	}
	if got := readPaddleUser(t, tc.DB, userID); got.status != statusActive || got.subID != "sub_new" {
		t.Fatalf("live subscription overwritten: %+v", got)
	}
}

// After a user moves to Paddle, late Lemon Squeezy events for their old
// subscription are acknowledged and ignored.
func TestLemonSqueezyWebhook_IgnoredForPaddleUser(t *testing.T) {
	h, e, tc, fake := setupPaddleWebhook(t)
	userID := testkit.SeedUser(t, tc.Queries, "moved@example.com")

	live := paddleSub("sub_p", userID, "active", `,"next_billed_at":"2031-01-01T00:00:00Z"`)
	fake.set("sub_p", live)
	body := paddleEvent("subscription.created", live)
	if _, err := deliverPaddle(h, e, body, paddle.SignPayload(testPaddleSecret, []byte(body), time.Now())); err != nil {
		t.Fatal(err)
	}

	ls := `{"meta":{"event_name":"subscription_expired","custom_data":{"user_id":"` + userID + `"}},` +
		`"data":{"id":"123","type":"subscriptions","attributes":{"status":"expired","customer_id":42,"variant_id":7}}}`
	rec, err := deliverWebhook(h, e, ls, signWebhook(ls))
	if err != nil || rec.Code != http.StatusOK {
		t.Fatalf("LS event should be acknowledged: err=%v", err)
	}
	if got := readPaddleUser(t, tc.DB, userID); got.status != statusActive || got.provider != "paddle" {
		t.Fatalf("LS event touched Paddle user: %+v", got)
	}
}
