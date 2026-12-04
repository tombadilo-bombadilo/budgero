package lemonsqueezy

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func fakeLS(t *testing.T, pages map[string]string, status int) *Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer k" {
			t.Errorf("missing auth")
		}
		if status != 0 {
			w.WriteHeader(status)
			return
		}
		key := r.URL.Path
		if p := r.URL.Query().Get("page[number]"); p != "" {
			key += "#" + p
		}
		body, ok := pages[key]
		if !ok {
			t.Errorf("unexpected request %s", r.URL)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(strings.ReplaceAll(body, "HOST", "http://"+r.Host)))
	}))
	t.Cleanup(srv.Close)
	old := LedgerAPIBase
	LedgerAPIBase = srv.URL
	t.Cleanup(func() { LedgerAPIBase = old })
	return &Client{apiKey: "k", storeID: "7", httpClient: srv.Client()}
}

func TestLedgerMapsInvoicesRefundsAndSubscriptions(t *testing.T) {
	c := fakeLS(t, map[string]string{
		"/v1/variants": `{"data":[{"id":"11","attributes":{"interval":"year","interval_count":1}},{"id":"12","attributes":{"interval":"month","interval_count":1}}],"links":{}}`,
		"/v1/subscription-invoices": `{"data":[
			{"id":"i1","attributes":{"store_id":7,"subscription_id":100,"billing_reason":"initial","status":"paid","total_usd":3500,"tax_usd":262,"created_at":"2026-01-10T10:00:00.000000Z","updated_at":"2026-01-10T10:00:00.000000Z","test_mode":false}},
			{"id":"i9","attributes":{"store_id":8,"subscription_id":999,"status":"paid","total_usd":100,"created_at":"2026-01-10T10:00:00.000000Z"}}
		],"links":{"next":"HOST/v1/subscription-invoices?page[number]=2&page[size]=100"}}`,
		"/v1/subscription-invoices#2": `{"data":[
			{"id":"i2","attributes":{"store_id":7,"subscription_id":200,"billing_reason":"initial","status":"partial_refund","total_usd":400,"tax_usd":0,"refunded_amount_usd":200,"created_at":"2026-02-01T00:00:00.000000Z","updated_at":"2026-02-03T00:00:00.000000Z"}},
			{"id":"i3","attributes":{"store_id":7,"subscription_id":200,"status":"pending","total_usd":400,"created_at":"2026-03-01T00:00:00.000000Z"}}
		],"links":{"next":null}}`,
		"/v1/subscriptions": `{"data":[
			{"id":"100","attributes":{"store_id":7,"customer_id":5,"variant_id":11,"status":"active","cancelled":false,"created_at":"2026-01-10T10:00:00.000000Z","updated_at":"2026-01-10T10:00:00.000000Z","renews_at":"2027-01-10T10:00:00.000000Z"}},
			{"id":"200","attributes":{"store_id":7,"customer_id":6,"variant_id":12,"status":"cancelled","cancelled":true,"created_at":"2026-02-01T00:00:00.000000Z","updated_at":"2026-02-15T00:00:00.000000Z","ends_at":"2026-03-01T00:00:00.000000Z"}}
		],"links":{}}`,
	}, 0)
	payments, subs, err := c.Ledger(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(payments) != 3 {
		t.Fatalf("payments = %+v", payments)
	}
	if p := payments[0]; p.ProviderID != "i1" || p.AmountCents != 3500 || p.TaxCents != 262 || p.SubscriptionID != "100" {
		t.Errorf("i1 = %+v", p)
	}
	if r := payments[2]; r.ProviderID != "i2:refund" || r.Kind != "refund" || r.AmountCents != 200 || !r.PaidAt.Equal(time.Date(2026, 2, 3, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("refund = %+v", r)
	}
	if len(subs) != 2 {
		t.Fatalf("subs = %+v", subs)
	}
	if s := subs[0]; s.Interval != "year" || s.PriceCents != 3500 || s.CustomerID != "5" || s.EndedAt != nil {
		t.Errorf("sub 100 = %+v", s)
	}
	if s := subs[1]; s.Interval != "month" || s.CanceledAt == nil || s.EndedAt == nil || !s.EndedAt.Equal(time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("sub 200 = %+v", s)
	}
}

func TestLedgerStopsOnRateLimit(t *testing.T) {
	c := fakeLS(t, nil, http.StatusTooManyRequests)
	_, _, err := c.Ledger(context.Background(), 0)
	var rl *RateLimitError
	if !errors.As(err, &rl) {
		t.Fatalf("err = %v, want RateLimitError", err)
	}
}
