package polar

import (
	"encoding/json"
	"testing"
	"time"

	"budgero-server/internal/domain"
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
	period := `"current_period_start":"2026-11-01T00:00:00Z","current_period_end":"2026-12-01T00:00:00Z"`
	tests := []struct{ name, raw, status, endsAt string }{
		{"active", `{"status":"active",` + period + `}`, domain.SubscriptionActive, "2026-12-01"},
		{"cancel at period end", `{"status":"active","cancel_at_period_end":true,"ends_at":"2026-12-01T00:00:00Z",` + period + `}`, domain.SubscriptionCancelled, "2026-12-01"},
		{"past due", `{"status":"past_due",` + period + `}`, domain.SubscriptionPastDue, ""},
		{"unpaid", `{"status":"unpaid",` + period + `}`, domain.SubscriptionPastDue, ""},
		{"paused", `{"status":"paused"}`, domain.SubscriptionPaused, ""},
		{"canceled is expired", `{"status":"canceled","ended_at":"2026-11-20T00:00:00Z"}`, domain.SubscriptionExpired, "2026-11-20"},
		{"incomplete", `{"status":"incomplete"}`, domain.SubscriptionInactive, ""},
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

func TestUserID(t *testing.T) {
	if got := mustSub(t, `{"metadata":{"user_id":"u1"},"customer":{"external_id":"u2"}}`).UserID(); got != "u1" {
		t.Errorf("metadata wins: %q", got)
	}
	if got := mustSub(t, `{"metadata":{},"customer":{"external_id":"u2"}}`).UserID(); got != "u2" {
		t.Errorf("external id fallback: %q", got)
	}
}

func TestVerifyWebhook(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	c := NewClient("tok", "", "polar_whs_test", true)
	c.now = func() time.Time { return now }
	body := []byte(`{"type":"subscription.active"}`)
	ts := "1800000000"
	good := "v1," + SignPayload("polar_whs_test", "msg_1", ts, body)
	if !c.VerifyWebhook(body, "msg_1", ts, good) {
		t.Fatal("valid signature rejected")
	}
	if !c.VerifyWebhook(body, "msg_1", ts, "v1,AAAA "+good) {
		t.Error("multi-signature header rejected")
	}
	for name, args := range map[string][3]string{
		"wrong id":      {"msg_2", ts, good},
		"old timestamp": {"msg_1", "1799990000", "v1," + SignPayload("polar_whs_test", "msg_1", "1799990000", body)},
		"wrong secret":  {"msg_1", ts, "v1," + SignPayload("other", "msg_1", ts, body)},
		"no header":     {"msg_1", ts, ""},
	} {
		if c.VerifyWebhook(body, args[0], args[1], args[2]) {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestSigningKeyStandardSecret(t *testing.T) {
	// whsec_ secrets carry the key base64-encoded: "key" -> a2V5.
	if got := string(signingKey("whsec_a2V5")); got != "key" {
		t.Errorf("whsec_ key = %q", got)
	}
	if got := string(signingKey("polar_whs_raw")); got != "polar_whs_raw" {
		t.Errorf("raw key = %q", got)
	}
}
