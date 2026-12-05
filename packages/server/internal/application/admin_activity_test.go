package application

import (
	"testing"
	"time"

	"budgero-server/internal/domain"
)

func TestBuildRecentActivity(t *testing.T) {
	ts := func(s string) time.Time { v, _ := time.Parse(time.RFC3339, s); return v }
	tp := func(s string) *time.Time { v := ts(s); return &v }
	users := map[string]activityUser{
		"u1": {name: "Ana", email: "ana@example.com", created: ts("2026-12-01T10:00:00Z"), hasCreated: true},
		"u2": {email: "bo@example.com", created: ts("2026-12-02T10:00:00Z"), hasCreated: true},
		"u3": {email: "blocked@example.com", created: ts("2026-12-03T10:00:00Z"), hasCreated: true, blocked: true},
		"u4": {email: "nodate@example.com"},
	}
	subs := []domain.LedgerSubscription{
		{Provider: "creem", ProviderID: "s1", UserID: "u1", Interval: "month", PriceCents: 400,
			StartedAt: ts("2026-12-01T12:00:00Z"), CanceledAt: tp("2026-12-04T09:00:00Z")},
		{Provider: "lemonsqueezy", ProviderID: "s2", UserID: "u9", Interval: "year", PriceCents: 3500,
			StartedAt: ts("2025-12-02T12:00:00Z")},
	}
	payments := []domain.LedgerPayment{
		// The purchase itself, 2 minutes after the subscription started: folded in.
		{Provider: "creem", ProviderID: "p1", SubscriptionID: "s1", UserID: "u1", Kind: "payment", AmountCents: 400, Currency: "USD", PaidAt: ts("2026-12-01T12:02:00Z")},
		// A renewal a year later: shown as a payment.
		{Provider: "lemonsqueezy", ProviderID: "p2", SubscriptionID: "s2", UserID: "u9", Kind: "payment", AmountCents: 3500, Currency: "USD", PaidAt: ts("2026-12-02T12:00:00Z")},
		{Provider: "lemonsqueezy", ProviderID: "p2:refund", SubscriptionID: "s2", Kind: "refund", AmountCents: 3500, Currency: "USD", PaidAt: ts("2026-12-03T12:00:00Z")},
	}
	got := BuildRecentActivity(payments, subs, users, 20, ts("2026-12-05T00:00:00Z"))

	want := []struct{ typ, user string }{
		{domain.ActivityCancellation, "Ana"},
		{domain.ActivityRefund, ""},
		{domain.ActivityPayment, ""}, // u9 is not a known account
		{domain.ActivitySignup, "bo@example.com"},
		{domain.ActivitySubscription, "Ana"},
		{domain.ActivitySignup, "Ana"},
		{domain.ActivitySubscription, ""},
	}
	if len(got) != len(want) {
		for _, g := range got {
			t.Logf("%s %s %s", g.Timestamp.Format(time.RFC3339), g.Type, g.User)
		}
		t.Fatalf("got %d items, want %d", len(got), len(want))
	}
	for i, w := range want {
		if got[i].Type != w.typ || got[i].User != w.user {
			t.Errorf("item %d = %s/%q, want %s/%q", i, got[i].Type, got[i].User, w.typ, w.user)
		}
	}
	if got[4].AmountCents == nil || *got[4].AmountCents != 400 || got[4].Interval != "month" || got[4].Provider != "creem" {
		t.Errorf("subscription item = %+v", got[4])
	}
	if got[0].Email != "ana@example.com" {
		t.Errorf("cancellation email = %q", got[0].Email)
	}

	if short := BuildRecentActivity(payments, subs, users, 2, ts("2026-12-05T00:00:00Z")); len(short) != 2 || short[0].Type != domain.ActivityCancellation {
		t.Errorf("limit 2 = %+v", short)
	}
}
