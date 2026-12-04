package handler_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
)

func getRevenue(t *testing.T, selfHost bool, query string) (*httptest.ResponseRecorder, error) {
	t.Helper()
	h, e, tc := setupVersionHandler(t, selfHost, nil)
	for _, q := range []string{
		`INSERT INTO users (id, email, created_at, subscribed_at) VALUES
			('a', 'a@example.com', '2026-10-05 09:00:00.1 +0000 UTC m=+1.0', NULL),
			('b', 'b@example.com', '2026-10-20 09:00:00.1 +0000 UTC m=+1.0', '2026-10-25 10:00:00.5 '),
			('c', 'user_x@clerk.user', '2026-10-21 09:00:00 +0000 UTC', NULL)`,
		`INSERT INTO billing_subscriptions (provider, provider_id, user_id, status, interval, interval_count, price_cents, started_at, test_mode, updated_at) VALUES
			('lemonsqueezy', '1', 'b', 'active', 'year', 1, 3600, '2026-10-25 10:00:00', 0, '2026-10-25 10:00:00'),
			('creem', 'sub_t', NULL, 'active', 'month', 1, 400, '2026-10-26 10:00:00', 1, '2026-10-26 10:00:00')`,
		`INSERT INTO billing_payments (provider, provider_id, subscription_id, user_id, kind, amount_cents, tax_cents, paid_at, test_mode) VALUES
			('lemonsqueezy', 'i1', '1', 'b', 'payment', 3600, 0, '2026-10-25 10:00:00', 0),
			('creem', 't1', 'sub_t', NULL, 'payment', 400, 0, '2026-10-26 10:00:00', 1)`,
	} {
		if _, err := tc.DB.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	rec := httptest.NewRecorder()
	err := h.GetAdminRevenue(e.NewContext(httptest.NewRequest(http.MethodGet, "/admin/revenue?"+query, http.NoBody), rec))
	return rec, err
}

func TestGetAdminRevenue(t *testing.T) {
	rec, err := getRevenue(t, false, "from=2026-10-01&to=2026-10-31&granularity=month")
	if err != nil {
		t.Fatal(err)
	}
	var body struct {
		KPIs struct {
			MRRCents   float64 `json:"mrr_cents"`
			ActiveSubs int     `json:"active_subs"`
			NetCents   int64   `json:"net_cents"`
			Signups    int     `json:"signups"`
			Paid       int     `json:"paid"`
		} `json:"kpis"`
		Buckets []struct {
			Start      string `json:"start"`
			GrossCents int64  `json:"gross_cents"`
		} `json:"buckets"`
	}
	if jsonErr := json.Unmarshal(rec.Body.Bytes(), &body); jsonErr != nil {
		t.Fatal(jsonErr)
	}
	// Test-mode rows are left out; the Clerk placeholder isn't a sign-up.
	if body.KPIs.MRRCents != 300 || body.KPIs.ActiveSubs != 1 || body.KPIs.NetCents != 3600 || body.KPIs.Signups != 2 || body.KPIs.Paid != 1 {
		t.Fatalf("kpis = %+v", body.KPIs)
	}
	if len(body.Buckets) != 1 || body.Buckets[0].Start != "2026-10-01" || body.Buckets[0].GrossCents != 3600 {
		t.Fatalf("buckets = %+v", body.Buckets)
	}

	for _, q := range []string{"granularity=hourly", "from=yesterday", "from=2026-10-31&to=2026-10-01", "from=2020-01-01&to=2026-01-01&granularity=day"} {
		_, qErr := getRevenue(t, false, q)
		var he *echo.HTTPError
		if !errors.As(qErr, &he) || he.Code != http.StatusBadRequest {
			t.Errorf("%s: err = %v, want 400", q, qErr)
		}
	}

	_, err = getRevenue(t, true, "")
	var he *echo.HTTPError
	if !errors.As(err, &he) || he.Code != http.StatusNotFound {
		t.Fatalf("self-host err = %v, want 404", err)
	}
}
