package paddle

import (
	"encoding/json"
	"testing"
	"time"

	"budgero-server/internal/domain"
)

const testSecret = "pdl_ntfset_test" //nolint:gosec // G101: test-only HMAC key

func TestVerifyWebhookSignature(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	c := NewClient("", "", testSecret)
	c.now = func() time.Time { return now }
	body := []byte(`{"event_type":"subscription.created"}`)

	good := SignPayload(testSecret, body, now)
	if !c.VerifyWebhookSignature(body, good) {
		t.Fatal("valid signature rejected")
	}
	cases := map[string]string{
		"tampered body":  "",
		"wrong secret":   SignPayload("other", body, now),
		"too old":        SignPayload(testSecret, body, now.Add(-SignatureTolerance-time.Second)),
		"from future":    SignPayload(testSecret, body, now.Add(SignatureTolerance+time.Second)),
		"no h1":          "ts=1800000000",
		"garbage":        "nonsense",
		"non-numeric ts": "ts=abc;h1=00",
	}
	for name, header := range cases {
		b := body
		if name == "tampered body" {
			header, b = good, []byte(`{"event_type":"subscription.canceled"}`)
		}
		if c.VerifyWebhookSignature(b, header) {
			t.Errorf("%s: accepted", name)
		}
	}

	// During secret rotation Paddle sends several h1 values.
	rotated := good + ";h1=deadbeef"
	if !c.VerifyWebhookSignature(body, "ts=1800000000;h1=deadbeef;"+rotated[len("ts=1800000000;"):]) {
		t.Error("multi-h1 header with one valid signature rejected")
	}

	unset := NewClient("", "", "")
	if unset.VerifyWebhookSignature(body, good) {
		t.Error("accepted with no secret configured")
	}
}

func mustSub(t *testing.T, raw string) *Subscription {
	t.Helper()
	var s Subscription
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		t.Fatal(err)
	}
	return &s
}

func TestMapState(t *testing.T) {
	period := `"current_billing_period":{"starts_at":"2026-11-01T00:00:00Z","ends_at":"2026-12-01T00:00:00Z"}`
	tests := []struct {
		name, raw, status string
		endsAt            string
	}{
		{"active", `{"status":"active","next_billed_at":"2026-12-01T00:00:00Z",` + period + `}`, domain.SubscriptionActive, "2026-12-01T00:00:00Z"},
		{"scheduled cancel", `{"status":"active","next_billed_at":null,"scheduled_change":{"action":"cancel","effective_at":"2026-12-01T00:00:00Z"},` + period + `}`, domain.SubscriptionCancelled, "2026-12-01T00:00:00Z"},
		{"scheduled pause stays active", `{"status":"active","next_billed_at":"2026-12-01T00:00:00Z","scheduled_change":{"action":"pause","effective_at":"2026-12-01T00:00:00Z"},` + period + `}`, domain.SubscriptionActive, "2026-12-01T00:00:00Z"},
		{"past due", `{"status":"past_due",` + period + `}`, domain.SubscriptionPastDue, ""},
		{"paused", `{"status":"paused"}`, domain.SubscriptionPaused, ""},
		{"canceled is expired", `{"status":"canceled","canceled_at":"2026-12-01T00:00:00Z"}`, domain.SubscriptionExpired, "2026-12-01T00:00:00Z"},
		{"unknown", `{"status":"weird"}`, domain.SubscriptionInactive, ""},
	}
	for _, tt := range tests {
		st := MapState(mustSub(t, tt.raw))
		if st.Status != tt.status {
			t.Errorf("%s: status %q, want %q", tt.name, st.Status, tt.status)
		}
		got := ""
		if st.EndsAt != nil {
			got = st.EndsAt.UTC().Format(time.RFC3339)
		}
		if got != tt.endsAt {
			t.Errorf("%s: ends_at %q, want %q", tt.name, got, tt.endsAt)
		}
	}
	// Past-due access lasts until the period ends (domain expires it after).
	pd := MapState(mustSub(t, `{"status":"past_due",`+period+`}`))
	if pd.CurrentPeriodEnd == nil || pd.CurrentPeriodEnd.Format("2006-01-02") != "2026-12-01" {
		t.Errorf("past_due current_period_end = %v", pd.CurrentPeriodEnd)
	}
}

func TestTransactionToInvoice(t *testing.T) {
	var txn Transaction
	raw := `{"id":"txn_1","status":"completed","origin":"subscription_recurring","currency_code":"USD",
		"billed_at":"2026-11-01T00:00:00Z","created_at":"2026-10-31T23:59:00Z",
		"details":{"totals":{"subtotal":"367","discount":"0","tax":"33","total":"400","grand_total":"400"}},
		"payments":[{"status":"captured","method_details":{"type":"card","card":{"type":"visa","last4":"4242"}}}]}`
	if err := json.Unmarshal([]byte(raw), &txn); err != nil {
		t.Fatal(err)
	}
	inv, ok := transactionToInvoice(&txn, true)
	if !ok {
		t.Fatal("completed transaction skipped")
	}
	if inv.Status != invoicePaid || inv.BillingReason != "renewal" || inv.Total != 400 || inv.TotalFormatted != "$4.00" ||
		inv.TaxFormatted != "$0.33" || inv.CardBrand != "visa" || inv.CardLastFour != "4242" || !inv.TestMode ||
		inv.CreatedAt.Format(time.RFC3339) != "2026-11-01T00:00:00Z" {
		t.Errorf("unexpected invoice: %+v", inv)
	}
	for _, st := range []string{"draft", "ready"} {
		if _, ok := transactionToInvoice(&Transaction{Status: st}, false); ok {
			t.Errorf("%s transaction listed as invoice", st)
		}
	}
}

func TestFormatMoney(t *testing.T) {
	for in, want := range map[[2]string]string{
		{"3500", "USD"}: "$35.00", {"5", "EUR"}: "€0.05", {"400", "RSD"}: "RSD 4.00", {"-150", "USD"}: "-$1.50",
	} {
		if got := formatMoney(Money{Amount: in[0]}.Cents(), in[1]); got != want {
			t.Errorf("formatMoney(%v) = %q, want %q", in, got, want)
		}
	}
}
