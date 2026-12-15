package creem

import (
	"encoding/json"
	"testing"
	"time"

	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/external"
)

func mustSub(t *testing.T, raw string) *Subscription {
	t.Helper()
	var s Subscription
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		t.Fatal(err)
	}
	return &s
}

func TestMapState(t *testing.T) {
	period := `"current_period_start_date":"2026-11-01T00:00:00.000Z","current_period_end_date":"2026-12-01T00:00:00.000Z"`
	tests := []struct{ name, raw, status, endsAt string }{
		{"active", `{"status":"active","next_transaction_date":"2026-12-01T00:00:00.000Z",` + period + `}`, domain.SubscriptionActive, "2026-12-01"},
		{"scheduled cancel keeps access", `{"status":"scheduled_cancel",` + period + `}`, domain.SubscriptionCancelled, "2026-12-01"},
		{"past due", `{"status":"past_due",` + period + `}`, domain.SubscriptionPastDue, ""},
		{"unpaid is past due", `{"status":"unpaid",` + period + `}`, domain.SubscriptionPastDue, ""},
		{"paused", `{"status":"paused"}`, domain.SubscriptionPaused, ""},
		{"canceled is expired", `{"status":"canceled","canceled_at":"2026-11-20T00:00:00.000Z"}`, domain.SubscriptionExpired, "2026-11-20"},
		{"expired", `{"status":"expired",` + period + `}`, domain.SubscriptionExpired, "2026-12-01"},
		{"unknown", `{"status":"weird"}`, domain.SubscriptionInactive, ""},
	}
	for _, tt := range tests {
		st := MapState(mustSub(t, tt.raw))
		if st.Status != tt.status {
			t.Errorf("%s: status %q, want %q", tt.name, st.Status, tt.status)
		}
		got := ""
		if st.EndsAt != nil {
			got = st.EndsAt.UTC().Format("2006-01-02")
		}
		if got != tt.endsAt {
			t.Errorf("%s: ends_at %q, want %q", tt.name, got, tt.endsAt)
		}
	}
}

func TestSubscriptionRefsAndMetadata(t *testing.T) {
	expanded := mustSub(t, `{"id":"sub_1","status":"active","product":{"id":"prod_y","billing_period":"every-year","price":3500},"customer":{"id":"cust_1","email":"a@b.c"},"metadata":{"user_id":"u1"}}`)
	snap := SnapshotOf(expanded)
	if snap.VariantID != "prod_y" || snap.CustomerID != "cust_1" || snap.UserID != "u1" || snap.Interval != "year" {
		t.Errorf("expanded: %+v", snap)
	}
	flat := mustSub(t, `{"id":"sub_2","status":"active","product":"prod_m","customer":"cust_2"}`)
	snap = SnapshotOf(flat)
	if snap.VariantID != "prod_m" || snap.CustomerID != "cust_2" || snap.UserID != "" {
		t.Errorf("flat: %+v", snap)
	}
}

func TestVerifyWebhookSignature(t *testing.T) {
	c := NewClient("creem_test_x", "", "whsec_test")
	body := []byte(`{"eventType":"subscription.paid"}`)
	if !c.VerifyWebhookSignature(body, SignPayload("whsec_test", body)) {
		t.Fatal("valid signature rejected")
	}
	if c.VerifyWebhookSignature(body, SignPayload("other", body)) {
		t.Error("wrong secret accepted")
	}
	if c.VerifyWebhookSignature([]byte(`{"eventType":"subscription.expired"}`), SignPayload("whsec_test", body)) {
		t.Error("tampered body accepted")
	}
	if NewClient("creem_test_x", "", "").VerifyWebhookSignature(body, SignPayload("", body)) {
		t.Error("accepted with no secret configured")
	}
}

func TestTransactionToInvoice(t *testing.T) {
	var txn Transaction
	if err := json.Unmarshal([]byte(`{"id":"tran_1","amount":400,"amount_paid":400,"tax_amount":33,"currency":"USD","status":"paid","created_at":1794700800000,"mode":"test"}`), &txn); err != nil {
		t.Fatal(err)
	}
	inv := transactionToInvoice(&txn)
	if inv.Status != invoicePaid || inv.TotalFormatted != "$4.00" || inv.TaxFormatted != "$0.33" || !inv.TestMode ||
		!inv.CreatedAt.Equal(time.UnixMilli(1794700800000).UTC()) {
		t.Errorf("unexpected invoice: %+v", inv)
	}
	txn.RefundedAmount = 400
	if inv = transactionToInvoice(&txn); !inv.Refunded || inv.Status != invoiceRefunded {
		t.Errorf("refund not mapped: %+v", inv)
	}
}

func TestSnapshotOf_LastPayment(t *testing.T) {
	cases := map[string]*external.PaymentAmount{
		// Tax-exclusive: amount_paid includes the tax.
		`{"id":"sub_1","status":"active","last_transaction":{"amount":3500,"amount_paid":4200,"tax_amount":700,"currency":"USD"}}`: {NetCents: 3500, Currency: "USD"},
		// A discount lowers what was paid.
		`{"id":"sub_1","status":"active","last_transaction":{"amount":3500,"amount_paid":2800,"tax_amount":0,"discount_amount":700,"currency":"USD"}}`: {NetCents: 2800, Currency: "USD"},
		// Nothing paid yet (trial).
		`{"id":"sub_1","status":"trialing","last_transaction":{"amount":3500,"amount_paid":0,"discount_amount":3500,"currency":"USD"}}`: {NetCents: 0, Currency: "USD"},
		// No transaction, or only its ID: unknown, and the event still decodes.
		`{"id":"sub_1","status":"active"}`:                             nil,
		`{"id":"sub_1","status":"active","last_transaction":null}`:     nil,
		`{"id":"sub_1","status":"active","last_transaction":"tran_1"}`: nil,
	}
	for body, want := range cases {
		var sub Subscription
		if err := json.Unmarshal([]byte(body), &sub); err != nil {
			t.Fatalf("%s: %v", body, err)
		}
		got := SnapshotOf(&sub).LastPayment
		if (got == nil) != (want == nil) || (got != nil && *got != *want) {
			t.Errorf("%s: LastPayment = %+v, want %+v", body, got, want)
		}
	}
}
