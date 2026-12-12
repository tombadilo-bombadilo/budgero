package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"budgero-server/internal/adapter/driving/http/handler"
	"budgero-server/internal/testkit"

	"github.com/labstack/echo/v4"
)

// fakeCreemCancel answers POST /v1/subscriptions/{id}/cancel with a
// scheduled-cancel subscription, or 500 when fail is set.
type fakeCreemCancel struct {
	mu     sync.Mutex
	fail   bool
	userID string
	calls  int
}

func (f *fakeCreemCancel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Method != http.MethodPost || r.URL.Path != "/v1/subscriptions/sub_c/cancel" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	f.calls++
	if f.fail {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"status":500,"message":["boom"]}`))
		return
	}
	_, _ = w.Write([]byte(creemSub("sub_c", f.userID, "scheduled_cancel", "")))
}

type cancelFixture struct {
	h    *handler.Handlers
	e    *echo.Echo
	tc   *testkit.TestContext
	fake *fakeCreemCancel
}

func setupCancel(t *testing.T) *cancelFixture {
	t.Helper()
	return setupCancelWithClerk(t, "")
}

// setupClerkCancel also configures a Clerk key, for the Clerk user sync.
func setupClerkCancel(t *testing.T) *cancelFixture {
	t.Helper()
	return setupCancelWithClerk(t, "sk_test_fake")
}

func setupCancelWithClerk(t *testing.T, clerkKey string) *cancelFixture {
	t.Helper()
	fake := &fakeCreemCancel{}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)

	sqlDB, queries, services, cfg := testkit.NewTestServices(t, false)
	cfg.Auth.ClerkSecretKey = clerkKey
	cfg.Creem.APIKey = "creem_test_key"
	cfg.Creem.APIBaseURL = srv.URL
	cfg.Creem.WebhookSecret = testCreemSecret
	h := handler.NewHandlers(services, nil, handler.Options{Config: cfg})
	return &cancelFixture{h: h, e: echo.New(), tc: &testkit.TestContext{DB: sqlDB, Queries: queries}, fake: fake}
}

// seedSubscriber creates an active user whose subscription is at provider
// ("creem" or "" for Lemon Squeezy).
func (f *cancelFixture) seedSubscriber(t *testing.T, email, provider string) string {
	t.Helper()
	userID := testkit.SeedUser(t, f.tc.Queries, email)
	if _, err := f.tc.DB.ExecContext(context.Background(),
		`UPDATE users SET subscription_id = 'sub_c', customer_id = 'cust_1', subscription_status = 'active',
		 payment_provider = ? WHERE id = ?`, provider, userID); err != nil {
		t.Fatalf("seed subscription: %v", err)
	}
	f.fake.mu.Lock()
	f.fake.userID = userID
	f.fake.mu.Unlock()
	return userID
}

func (f *cancelFixture) cancel(userID, body string) (*httptest.ResponseRecorder, error) {
	var req *http.Request
	if body == "" {
		req = httptest.NewRequest(http.MethodPost, "/api/v1/subscription/cancel", http.NoBody)
	} else {
		req = httptest.NewRequest(http.MethodPost, "/api/v1/subscription/cancel", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("User-Agent", "cancel-test-agent")
	rec := httptest.NewRecorder()
	c := f.e.NewContext(req, rec)
	c.Set("user_id", userID)
	return rec, f.h.CancelSubscription(c)
}

type feedbackRow struct {
	category, body, appVersion, userAgent string
	contactBack                           bool
}

func readFeedback(t *testing.T, tc *testkit.TestContext, userID string) []feedbackRow {
	t.Helper()
	rows, err := tc.DB.QueryContext(context.Background(),
		`SELECT category, body, app_version, user_agent, contact_back FROM user_feedback WHERE user_id = ? ORDER BY created_at`, userID)
	if err != nil {
		t.Fatalf("query feedback: %v", err)
	}
	defer func() { _ = rows.Close() }()
	var out []feedbackRow
	for rows.Next() {
		var r feedbackRow
		if err := rows.Scan(&r.category, &r.body, &r.appVersion, &r.userAgent, &r.contactBack); err != nil {
			t.Fatalf("scan feedback: %v", err)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows: %v", err)
	}
	return out
}

func TestCancelSubscription_StoresReasonAndNote(t *testing.T) {
	f := setupCancel(t)
	userID := f.seedSubscriber(t, "cancel-note@example.com", "creem")

	rec, err := f.cancel(userID, `{"reason":"too_expensive","note":"  Too pricey for me.\nMaybe later.  ","app_version":"1.25.0"}`)
	if err != nil || rec.Code != http.StatusOK {
		t.Fatalf("cancel: code=%d err=%v", rec.Code, err)
	}
	if got := readProviderUser(t, f.tc.DB, userID); got.status != statusCancelled {
		t.Fatalf("status = %q, want cancelled", got.status)
	}
	rows := readFeedback(t, f.tc, userID)
	if len(rows) != 1 {
		t.Fatalf("feedback rows = %d, want 1", len(rows))
	}
	want := feedbackRow{
		category:   "cancellation",
		body:       "reason: too_expensive\n\nToo pricey for me.\nMaybe later.",
		appVersion: "1.25.0",
		userAgent:  "cancel-test-agent",
	}
	if rows[0] != want {
		t.Fatalf("row = %+v, want %+v", rows[0], want)
	}
}

func TestCancelSubscription_NoBodyStillCancels(t *testing.T) {
	f := setupCancel(t)
	userID := f.seedSubscriber(t, "cancel-nobody@example.com", "creem")

	rec, err := f.cancel(userID, "")
	if err != nil || rec.Code != http.StatusOK {
		t.Fatalf("cancel: code=%d err=%v", rec.Code, err)
	}
	if got := readProviderUser(t, f.tc.DB, userID); got.status != statusCancelled {
		t.Fatalf("status = %q, want cancelled", got.status)
	}
	rows := readFeedback(t, f.tc, userID)
	if len(rows) != 1 || rows[0].category != "cancellation" || rows[0].body != "reason: not_given" {
		t.Fatalf("rows = %+v", rows)
	}
}

func TestCancelSubscription_BadBodyStillCancels(t *testing.T) {
	f := setupCancel(t)
	userID := f.seedSubscriber(t, "cancel-badjson@example.com", "creem")

	rec, err := f.cancel(userID, `{"reason":`)
	if err != nil || rec.Code != http.StatusOK {
		t.Fatalf("cancel: code=%d err=%v", rec.Code, err)
	}
	if rows := readFeedback(t, f.tc, userID); len(rows) != 1 || rows[0].body != "reason: not_given" {
		t.Fatalf("rows = %+v", rows)
	}
}

func TestCancelSubscription_SanitizesReasonAndCapsNote(t *testing.T) {
	cases := []struct {
		name, reason, wantReason string
	}{
		{"known", "switching_apps", "switching_apps"},
		{"option-like unknown kept", "new_option", "new_option"},
		{"free text becomes other", "My bank is slow!", "other"},
		{"markup becomes other", "<script>x</script>", "other"},
		{"too long becomes other", strings.Repeat("a", 41), "other"},
	}
	for i, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			f := setupCancel(t)
			userID := f.seedSubscriber(t, "cancel-reason-"+string(rune('a'+i))+"@example.com", "creem")
			body := `{"reason":` + jsonString(tt.reason) + `}`
			if rec, err := f.cancel(userID, body); err != nil || rec.Code != http.StatusOK {
				t.Fatalf("cancel: err=%v", err)
			}
			rows := readFeedback(t, f.tc, userID)
			if len(rows) != 1 || rows[0].body != "reason: "+tt.wantReason {
				t.Fatalf("rows = %+v, want reason %q", rows, tt.wantReason)
			}
		})
	}

	t.Run("note capped at 2000 characters", func(t *testing.T) {
		f := setupCancel(t)
		userID := f.seedSubscriber(t, "cancel-long@example.com", "creem")
		note := strings.Repeat("é", 2500)
		if rec, err := f.cancel(userID, `{"reason":"other","note":"`+note+`"}`); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("cancel: err=%v", err)
		}
		rows := readFeedback(t, f.tc, userID)
		if len(rows) != 1 || rows[0].body != "reason: other\n\n"+strings.Repeat("é", 2000) {
			t.Fatalf("note not capped: len=%d", len([]rune(rows[0].body)))
		}
	})
}

func TestCancelSubscription_FailedCancelStoresNothing(t *testing.T) {
	t.Run("managed provider", func(t *testing.T) {
		f := setupCancel(t)
		userID := f.seedSubscriber(t, "cancel-fail@example.com", "creem")
		f.fake.fail = true
		_, err := f.cancel(userID, `{"reason":"too_expensive","note":"bye"}`)
		requireHTTPStatus(t, err, http.StatusInternalServerError)
		if f.fake.calls != 1 {
			t.Fatalf("provider calls = %d, want 1", f.fake.calls)
		}
		if rows := readFeedback(t, f.tc, userID); len(rows) != 0 {
			t.Fatalf("rows = %+v, want none", rows)
		}
	})

	t.Run("lemon squeezy", func(t *testing.T) {
		// No LEMONSQUEEZY_API_KEY in tests: the LS cancel call fails.
		f := setupCancel(t)
		userID := f.seedSubscriber(t, "cancel-ls-fail@example.com", "")
		_, err := f.cancel(userID, `{"reason":"too_expensive","note":"bye"}`)
		requireHTTPStatus(t, err, http.StatusInternalServerError)
		if rows := readFeedback(t, f.tc, userID); len(rows) != 0 {
			t.Fatalf("rows = %+v, want none", rows)
		}
	})
}

func TestCancelSubscription_StorageFailureDoesNotFailCancel(t *testing.T) {
	f := setupCancel(t)
	userID := f.seedSubscriber(t, "cancel-nostore@example.com", "creem")
	if _, err := f.tc.DB.ExecContext(context.Background(), `DROP TABLE user_feedback`); err != nil {
		t.Fatalf("drop: %v", err)
	}
	rec, err := f.cancel(userID, `{"reason":"other","note":"x"}`)
	if err != nil || rec.Code != http.StatusOK {
		t.Fatalf("cancel: code=%d err=%v", rec.Code, err)
	}
	if got := readProviderUser(t, f.tc.DB, userID); got.status != statusCancelled {
		t.Fatalf("status = %q, want cancelled", got.status)
	}
}

func TestSubmitFeedback_RefusesCancellationCategory(t *testing.T) {
	f := setupCancel(t)
	userID := testkit.SeedUser(t, f.tc.Queries, "fb-cancel@example.com")

	for _, category := range []string{"cancellation", " Cancellation "} {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/feedback",
			strings.NewReader(`{"category":`+jsonString(category)+`,"body":"reason: other"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		c := f.e.NewContext(req, rec)
		c.Set("user_id", userID)
		requireHTTPStatus(t, f.h.SubmitFeedback(c), http.StatusBadRequest)
	}
	if rows := readFeedback(t, f.tc, userID); len(rows) != 0 {
		t.Fatalf("rows = %+v, want none", rows)
	}

	// The normal categories still work.
	req := httptest.NewRequest(http.MethodPost, "/api/v1/feedback",
		strings.NewReader(`{"category":"idea","body":"dark mode please"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	c := f.e.NewContext(req, rec)
	c.Set("user_id", userID)
	if err := f.h.SubmitFeedback(c); err != nil || rec.Code != http.StatusCreated {
		t.Fatalf("idea: code=%d err=%v", rec.Code, err)
	}
}

func jsonString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
