package domain

import (
	"testing"
	"time"
)

func TestParseStoredTimeProductionFormats(t *testing.T) {
	cases := map[string]string{
		"2025-09-12 22:49:03.430984431 +0000 UTC m=+6.454383225": "2025-09-12T22:49:03Z",
		"2025-09-12 22:49:03.43 +0000 UTC m=+6.45":               "2025-09-12T22:49:03Z",
		"2025-11-07 20:44:32 +0000 UTC":                          "2025-11-07T20:44:32Z",
		"2026-05-31 02:20:52.374542159 ":                         "2026-05-31T02:20:52Z",
		"2025-12-11 13:35:16":                                    "2025-12-11T13:35:16Z",
		"2026-11-17T00:29:41.503Z":                               "2026-11-17T00:29:41Z",
		"2026-01-02":                                             "2026-01-02T00:00:00Z",
	}
	for in, want := range cases {
		got, ok := ParseStoredTime(in)
		if !ok || got.Format(time.RFC3339) != want {
			t.Errorf("ParseStoredTime(%q) = %v, %v; want %s", in, got, ok, want)
		}
	}
	for _, bad := range []string{"", "   ", "not a date"} {
		if _, ok := ParseStoredTime(bad); ok {
			t.Errorf("ParseStoredTime(%q) ok, want false", bad)
		}
	}
}

func TestLedgerSubscriptionMonthlyCentsAndActive(t *testing.T) {
	start := time.Date(2026, 1, 10, 0, 0, 0, 0, time.UTC)
	end := time.Date(2026, 3, 10, 0, 0, 0, 0, time.UTC)
	y := LedgerSubscription{Interval: IntervalYear, IntervalCount: 1, PriceCents: 3600, StartedAt: start}
	q := LedgerSubscription{Interval: IntervalMonth, IntervalCount: 3, PriceCents: 900, StartedAt: start, EndedAt: &end}
	if y.MonthlyCents() != 300 || q.MonthlyCents() != 300 {
		t.Fatalf("monthly = %v, %v", y.MonthlyCents(), q.MonthlyCents())
	}
	if q.ActiveAt(start.Add(-time.Second)) || !q.ActiveAt(start) || !q.ActiveAt(end.Add(-time.Second)) || q.ActiveAt(end) {
		t.Fatal("ActiveAt boundaries wrong")
	}
	if NormalizeInterval("every-year") != IntervalYear || NormalizeInterval("Month") != IntervalMonth || NormalizeInterval("") != IntervalMonth {
		t.Fatal("NormalizeInterval")
	}
}
