package handler_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"budgero-server/internal/adapter/driving/http/handler"
	"budgero-server/internal/testkit"

	"github.com/labstack/echo/v4"
)

// liveCreem serves the Creem API calls the analytics paths make: the
// subscription re-read (fakeCreem), the plan list and checkout creation.
type liveCreem struct{ *fakeCreem }

func (f liveCreem) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/v1/products/search":
		_, _ = w.Write([]byte(`{"items":[` +
			`{"id":"prod_monthly","billing_type":"recurring","billing_period":"every-month","price":400,"currency":"USD","status":"active"},` +
			`{"id":"prod_yearly","billing_type":"recurring","billing_period":"every-year","price":3500,"currency":"USD","status":"active"}]}`))
	case "/v1/checkouts":
		_, _ = w.Write([]byte(`{"id":"ch_1","checkout_url":"https://checkout.example/ch_1"}`))
	default:
		f.fakeCreem.ServeHTTP(w, r)
	}
}

// setupLiveCreem is setupCreemWebhook with a live-mode key (test-mode
// events are never tracked) and a recording analytics tracker.
func setupLiveCreem(t *testing.T) (*handler.Handlers, *echo.Echo, *testkit.TestContext, *fakeCreem, *recordingTracker) {
	t.Helper()
	return setupTrackedCreem(t, "creem_live_key")
}

func setupTrackedCreem(t *testing.T, apiKey string) (*handler.Handlers, *echo.Echo, *testkit.TestContext, *fakeCreem, *recordingTracker) {
	t.Helper()
	fake := &fakeCreem{subs: map[string]string{}}
	srv := httptest.NewServer(liveCreem{fake})
	t.Cleanup(srv.Close)

	sqlDB, queries, services, cfg := testkit.NewTestServices(t, false)
	cfg.Creem.APIKey = apiKey
	cfg.Creem.APIBaseURL = srv.URL
	cfg.Creem.WebhookSecret = testCreemSecret
	rec := &recordingTracker{}
	services.Analytics = rec
	h := handler.NewHandlers(services, nil, handler.Options{Config: cfg})
	return h, echo.New(), &testkit.TestContext{DB: sqlDB, Queries: queries}, fake, rec
}

const (
	planYearly    = "yearly"
	amount35      = "35.00"
	providerCreem = "creem"
	eventPaid     = "subscription.paid"
	eventActive   = "subscription.active"
	currencyUSD   = "USD"
)

// firstPayment is the last_transaction of a first yearly payment: $35 plus
// $7 tax.
const firstPayment = `,"next_transaction_date":"2031-01-01T00:00:00.000Z","last_transaction":{"id":"tran_1",` +
	`"amount":3500,"amount_paid":4200,"tax_amount":700,"currency":"USD","status":"paid","created_at":1893456000000}`

func (r *recordingTracker) named(name string) []trackedEvent {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []trackedEvent
	for _, e := range r.events {
		if e.event.Name() == name {
			out = append(out, e)
		}
	}
	return out
}

func requireOneStart(t *testing.T, rec *recordingTracker, userID string) {
	t.Helper()
	starts := rec.named("subscription_started")
	if len(starts) != 1 {
		t.Fatalf("subscription_started sent %d times, want 1 (all events: %v)", len(starts), rec.names())
	}
	got := starts[0]
	props := got.event.Properties()
	if got.userID != userID || props["plan"] != planYearly || props["amount"] != amount35 || props["currency"] != currencyUSD {
		t.Fatalf("subscription_started = %v for %s", props, got.userID)
	}
}

// subscription_started is sent once per new subscription, whatever order
// Creem delivers its three checkout events in, and however often it retries.
func TestCreemAnalytics_StartedOnceInAnyOrder(t *testing.T) {
	orders := map[string][]string{
		"checkout first":   {"checkout.completed", "subscription.active", "subscription.paid"},
		"paid first":       {"subscription.paid", "subscription.active", "checkout.completed"},
		"paid then active": {"subscription.paid", "subscription.active"},
		"active then paid": {"subscription.active", "subscription.paid"},
		"retries":          {"subscription.paid", "subscription.paid", "subscription.active", "subscription.active", "checkout.completed", "checkout.completed"},
	}
	for name, events := range orders {
		t.Run(name, func(t *testing.T) {
			h, e, tc, fake, rec := setupLiveCreem(t)
			userID := testkit.SeedUser(t, tc.Queries, "order@example.com")
			paid := creemSub("sub_1", userID, "active", firstPayment)
			// subscription.active carries no transaction; the re-read does.
			active := creemSub("sub_1", userID, "active", "")
			fake.set("sub_1", paid)
			checkout := `{"id":"ch_1","status":"completed","metadata":{"user_id":"` + userID + `"},"customer":"cust_1","subscription":"sub_1"}`
			for _, ev := range events {
				body := map[string]string{"subscription.paid": paid, "subscription.active": active, "checkout.completed": checkout}[ev]
				if r, err := deliverCreem(h, e, creemEvent(ev, body)); err != nil || r.Code != http.StatusOK {
					t.Fatalf("%s: err=%v", ev, err)
				}
			}
			requireOneStart(t, rec, userID)
			if n := len(rec.named("subscription_renewed")); n != 0 {
				t.Fatalf("first payment tracked as a renewal %d times", n)
			}
		})
	}
}

// Deliveries that overlap (Creem sends them ~1 s apart and each re-reads the
// subscription first) still send one start.
func TestCreemAnalytics_StartedOnceWhenConcurrent(t *testing.T) {
	h, e, tc, fake, rec := setupLiveCreem(t)
	userID := testkit.SeedUser(t, tc.Queries, "race@example.com")
	paid := creemSub("sub_1", userID, "active", firstPayment)
	fake.set("sub_1", paid)
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		ev := eventPaid
		if i%2 == 1 {
			ev = eventActive
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			// The test database has no busy timeout, so overlapping
			// writes can fail with 500; Creem retries those.
			for try := 0; try < 20; try++ {
				if r, err := deliverCreem(h, e, creemEvent(ev, paid)); err == nil && r.Code == http.StatusOK {
					return
				}
				time.Sleep(5 * time.Millisecond)
			}
			t.Errorf("%s: never acknowledged", ev)
		}()
	}
	wg.Wait()
	requireOneStart(t, rec, userID)
}

// A second subscription of the same user is a new start; a renewal, a
// recovered payment and a plan change of the first one are not.
func TestCreemAnalytics_RenewalAndResubscribe(t *testing.T) {
	h, e, tc, fake, rec := setupLiveCreem(t)
	userID := testkit.SeedUser(t, tc.Queries, "renew@example.com")
	send := func(ev, body string) {
		t.Helper()
		if r, err := deliverCreem(h, e, creemEvent(ev, body)); err != nil || r.Code != http.StatusOK {
			t.Fatalf("%s: err=%v", ev, err)
		}
	}
	first := creemSub("sub_1", userID, "active", firstPayment)
	fake.set("sub_1", first)
	send("subscription.paid", first)
	requireOneStart(t, rec, userID)

	// Payment failed, then recovered: past_due -> active is not a new start.
	pastDue := creemSub("sub_1", userID, "past_due", "")
	fake.set("sub_1", pastDue)
	send("subscription.past_due", pastDue)
	fake.set("sub_1", first)
	send("subscription.active", first)
	requireOneStart(t, rec, userID)

	// The yearly renewal a year later: $35 + $7 tax again.
	renewal := strings.Replace(creemSub("sub_1", userID, "active", firstPayment),
		`"current_period_start_date":"2030-01-01T00:00:00.000Z"`, `"current_period_start_date":"2031-01-01T00:00:00.000Z"`, 1)
	fake.set("sub_1", renewal)
	send("subscription.paid", renewal)
	renewed := rec.named("subscription_renewed")
	if len(renewed) != 1 {
		t.Fatalf("subscription_renewed sent %d times, want 1", len(renewed))
	}
	if p := renewed[0].event.Properties(); p["amount"] != amount35 || p["currency"] != currencyUSD || p["plan"] != planYearly {
		t.Fatalf("subscription_renewed = %v", p)
	}
	requireOneStart(t, rec, userID)

	// The subscription ends and the user subscribes again: a new start.
	ended := creemSub("sub_1", userID, "expired", "")
	fake.set("sub_1", ended)
	send("subscription.expired", ended)
	second := creemSub("sub_2", userID, "active", firstPayment)
	fake.set("sub_2", second)
	send("subscription.paid", second)
	send("subscription.active", second)
	if n := len(rec.named("subscription_started")); n != 2 {
		t.Fatalf("subscription_started sent %d times after resubscribing, want 2", n)
	}
}

// Test-mode keys never send analytics.
func TestCreemAnalytics_TestModeNotTracked(t *testing.T) {
	h, e, tc, fake, rec := setupTrackedCreem(t, "creem_test_key")
	userID := testkit.SeedUser(t, tc.Queries, "sandbox@example.com")
	paid := creemSub("sub_t", userID, "active", firstPayment)
	fake.set("sub_t", paid)
	if r, err := deliverCreem(h, e, creemEvent("subscription.paid", paid)); err != nil || r.Code != http.StatusOK {
		t.Fatalf("paid: err=%v", err)
	}
	if names := rec.names(); len(names) != 0 {
		t.Fatalf("test-mode events tracked: %v", names)
	}
}

// Creating a checkout sends checkout_started with the plan and provider.
func TestCreemAnalytics_CheckoutStarted(t *testing.T) {
	h, e, tc, _, rec := setupLiveCreem(t)
	userID := testkit.SeedUser(t, tc.Queries, "checkout@example.com")
	req := httptest.NewRequest(http.MethodPost, "/api/v1/subscription/checkout", strings.NewReader(`{"variant_id":"prod_monthly"}`))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	c := e.NewContext(req, w)
	c.Set("user_id", userID)
	if err := h.CreateCheckoutSession(c); err != nil || w.Code != http.StatusOK {
		t.Fatalf("checkout: err=%v code=%d body=%s", err, w.Code, w.Body.String())
	}
	got := rec.named("checkout_started")
	if len(got) != 1 {
		t.Fatalf("checkout_started sent %d times: %v", len(got), rec.names())
	}
	if p := got[0].event.Properties(); got[0].userID != userID || p["plan"] != "monthly" || p["provider"] != providerCreem || len(p) != 2 {
		t.Fatalf("checkout_started = %v for %s", p, got[0].userID)
	}
}

// A Lemon Squeezy renewal invoice carries its amount: total minus tax.
func TestAnalytics_LemonSqueezyRenewalAmount(t *testing.T) {
	h, e, tc, rec := setupTrackedHandler(t)
	userID := testkit.SeedUser(t, tc.Queries, "ls-renew@example.com")
	renewal := `{"meta":{"event_name":"subscription_payment_success","custom_data":{"user_id":"` + userID + `"}},` +
		`"data":{"id":"inv_1","type":"subscription-invoices","attributes":{"billing_reason":"renewal","status":"paid",` +
		`"currency":"USD","subtotal":3500,"tax":700,"total":4200}}}`
	if r, err := deliverWebhook(h, e, renewal, signWebhook(renewal)); err != nil || r.Code != http.StatusOK {
		t.Fatalf("renewal: err=%v", err)
	}
	got := rec.named("subscription_renewed")
	if len(got) != 1 {
		t.Fatalf("subscription_renewed sent %d times", len(got))
	}
	if p := got[0].event.Properties(); p["amount"] != amount35 || p["currency"] != currencyUSD {
		t.Fatalf("subscription_renewed = %v", p)
	}
}
