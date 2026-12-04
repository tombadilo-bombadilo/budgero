package creem

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestCreemLedger(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		page := r.URL.Query().Get("page_number")
		switch r.URL.Path + "#" + page {
		case "/v1/transactions/search#1":
			_, _ = w.Write([]byte(`{"items":[
				{"id":"tran_1","amount":4000,"amount_paid":4000,"currency":"USD","tax_amount":300,"status":"paid","refunded_amount":null,"subscription":"sub_1","customer":"cust_1","description":"Subscription payment","created_at":1794875344930,"mode":"live"}
			],"pagination":{"next_page":2}}`))
		case "/v1/transactions/search#2":
			_, _ = w.Write([]byte(`{"items":[
				{"id":"tran_2","amount":400,"amount_paid":400,"currency":"USD","tax_amount":0,"status":"partialRefund","refunded_amount":399,"subscription":"sub_2","created_at":1794875000000,"mode":"test"},
				{"id":"tran_3","amount":400,"status":"pending","created_at":1794875000000}
			],"pagination":{"next_page":null}}`))
		case "/v1/subscriptions/search#1":
			_, _ = w.Write([]byte(`{"items":[
				{"id":"sub_1","status":"active","product":{"id":"p_y","price":4000,"billing_period":"every-year"},"customer":"cust_1","created_at":"2026-11-16T23:27:05.764Z","updated_at":"2026-11-16T23:27:05.764Z","current_period_end_date":"2027-11-16T23:27:05Z","metadata":{"user_id":"user_a"},"mode":"live"},
				{"id":"sub_2","status":"canceled","product":{"id":"p_m","price":400,"billing_period":"every-month"},"customer":{"id":"cust_2"},"created_at":"2026-11-10T00:00:00Z","updated_at":"2026-11-17T00:29:41.503Z","canceled_at":"2026-11-17T00:29:41.503Z","mode":"test"}
			],"pagination":{"next_page":null}}`))
		default:
			t.Errorf("unexpected %s", r.URL)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	c := NewClient("creem_test_x", srv.URL, "")
	payments, subs, err := c.Ledger(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(payments) != 3 || payments[0].AmountCents != 4000 || payments[0].TaxCents != 300 || payments[0].TestMode {
		t.Fatalf("payments = %+v", payments)
	}
	if r := payments[2]; r.Kind != "refund" || r.AmountCents != 399 || r.ProviderID != "tran_2:refund" || !r.TestMode {
		t.Errorf("refund = %+v", r)
	}
	if len(subs) != 2 {
		t.Fatalf("subs = %+v", subs)
	}
	if s := subs[0]; s.Interval != "year" || s.PriceCents != 4000 || s.UserID != "user_a" || s.EndedAt != nil {
		t.Errorf("sub_1 = %+v", s)
	}
	end := time.Date(2026, 11, 17, 0, 29, 41, 503000000, time.UTC)
	if s := subs[1]; s.CustomerID != "cust_2" || s.Interval != "month" || s.EndedAt == nil || !s.EndedAt.Equal(end) || !s.TestMode {
		t.Errorf("sub_2 = %+v", s)
	}
}
