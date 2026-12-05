package application

import (
	"testing"
	"time"

	"budgero-server/internal/domain"
)

func day(s string) time.Time {
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		panic(err)
	}
	return t
}

func dayPtr(s string) *time.Time { t := day(s); return &t }

func TestComputeRevenueReportMonthly(t *testing.T) {
	subs := []domain.LedgerSubscription{
		// yearly $36 → $3 MRR, active the whole time
		{Provider: "lemonsqueezy", ProviderID: "y1", UserID: "u1", Interval: "year", IntervalCount: 1, PriceCents: 3600, StartedAt: day("2026-01-15")},
		// monthly $4, cancelled 2026-02-20, access ends 2026-03-01
		{Provider: "lemonsqueezy", ProviderID: "m1", UserID: "u2", Interval: "month", IntervalCount: 1, PriceCents: 400,
			StartedAt: day("2026-01-20"), CanceledAt: dayPtr("2026-02-20"), EndedAt: dayPtr("2026-03-01")},
		// monthly $5 from March
		{Provider: "creem", ProviderID: "m2", Interval: "month", IntervalCount: 1, PriceCents: 500, StartedAt: day("2026-03-05")},
	}
	payments := []domain.LedgerPayment{
		{Provider: "lemonsqueezy", ProviderID: "p1", Kind: "payment", AmountCents: 3600, TaxCents: 300, PaidAt: day("2026-01-15")},
		{Provider: "lemonsqueezy", ProviderID: "p2", Kind: "payment", AmountCents: 400, PaidAt: day("2026-01-20")},
		{Provider: "lemonsqueezy", ProviderID: "p3", Kind: "payment", AmountCents: 400, PaidAt: day("2026-02-20")},
		{Provider: "lemonsqueezy", ProviderID: "p3:refund", Kind: "refund", AmountCents: 400, PaidAt: day("2026-02-22")},
		{Provider: "creem", ProviderID: "p4", Kind: "payment", AmountCents: 500, PaidAt: day("2026-03-05")},
	}
	users := []domain.RevenueUser{
		{ID: "u1", CreatedAt: day("2026-01-01")},                                     // paid via ledger in 14 days
		{ID: "u2", CreatedAt: day("2026-01-02")},                                     // paid in 18 days
		{ID: "u3", CreatedAt: day("2026-01-03"), SubscribedAt: dayPtr("2026-03-01")}, // paid late, via users column
		{ID: "u4", CreatedAt: day("2026-02-01")},                                     // never paid
		{ID: "u5", CreatedAt: day("2026-02-02"), Blocked: true},                      // excluded
	}
	r := ComputeRevenueReport(payments, subs, users, day("2026-01-01"), day("2026-03-31"), "month", day("2026-12-01"))

	if len(r.Buckets) != 3 {
		t.Fatalf("buckets = %d", len(r.Buckets))
	}
	jan, feb, mar := r.Buckets[0], r.Buckets[1], r.Buckets[2]
	if jan.GrossCents != 4000 || jan.TaxCents != 300 || jan.Payments != 2 || jan.NewSubs != 2 {
		t.Errorf("jan = %+v", jan)
	}
	// m1 is cancelled on 2026-02-20: churn is 1 of the 2 active at February start.
	if feb.GrossCents != 400 || feb.RefundCents != 400 || feb.NetCents != 0 || feb.Cancellations != 1 ||
		feb.Churned != 0 || feb.ChurnPct == nil || *feb.ChurnPct != 50 {
		t.Errorf("feb = %+v churn=%v", feb, feb.ChurnPct)
	}
	// m1's access ends on 2026-03-01 (Churned counts ends), but no cancellation in March.
	if mar.Churned != 1 || mar.ChurnPct == nil || *mar.ChurnPct != 0 || mar.NewSubs != 1 {
		t.Errorf("mar = %+v churn=%v", mar, mar.ChurnPct)
	}
	// Feb end: only y1 (300). m1 still has paid time left, but it is cancelled
	// and will not renew, so it no longer counts (matches the providers' "active").
	if feb.MRRCents != 300 || feb.ActiveYearly != 1 || feb.ActiveMonthly != 0 {
		t.Errorf("feb snapshot = %+v", feb)
	}
	if mar.MRRCents != 800 || mar.ActiveMonthly != 1 {
		t.Errorf("mar snapshot = %+v", mar)
	}
	if r.KPIs.MRRCents != 800 || r.KPIs.ActiveSubs != 2 || r.KPIs.NetCents != 4500 {
		t.Errorf("kpis = %+v", r.KPIs)
	}
	if r.KPIs.PrevNetCents != nil || r.KPIs.PrevMRRCents != nil {
		t.Errorf("no data before the range, prev should be nil: %+v", r.KPIs)
	}
	c := r.Cohorts
	if len(c) != 3 || c[0].Signups != 3 || c[0].Paid != 3 || c[0].PaidWithin30 != 2 || c[1].Signups != 1 || c[1].Paid != 0 {
		t.Errorf("cohorts = %+v", c)
	}
	if r.KPIs.Signups != 4 || r.KPIs.Paid != 3 || r.KPIs.TrialToPaidPct == nil || *r.KPIs.TrialToPaidPct != 75 {
		t.Errorf("trial→paid = %+v", r.KPIs)
	}
	if len(r.Sources) != 2 || r.Sources[0].Provider != "creem" || r.Sources[1].Payments != 4 {
		t.Errorf("sources = %+v", r.Sources)
	}
}

func TestComputeRevenueReportPreviousRangeAndWeeks(t *testing.T) {
	subs := []domain.LedgerSubscription{
		{ProviderID: "a", Interval: "month", IntervalCount: 1, PriceCents: 400, StartedAt: day("2026-01-05")},
	}
	payments := []domain.LedgerPayment{
		{ProviderID: "p1", Kind: "payment", AmountCents: 400, PaidAt: day("2026-01-05")},
		{ProviderID: "p2", Kind: "payment", AmountCents: 400, PaidAt: day("2026-02-05")},
	}
	r := ComputeRevenueReport(payments, subs, nil, day("2026-02-04"), day("2026-02-10"), "week", day("2026-12-01"))
	// 2026-02-04 is a Wednesday; weeks start Monday 02-02 and 02-09.
	if len(r.Buckets) != 2 || r.Buckets[0].Start != "2026-02-02" || r.Buckets[1].Start != "2026-02-09" {
		t.Fatalf("buckets = %+v", r.Buckets)
	}
	if r.Buckets[0].GrossCents != 400 {
		t.Errorf("week 1 gross = %d", r.Buckets[0].GrossCents)
	}
	if r.KPIs.PrevNetCents == nil || *r.KPIs.PrevNetCents != 0 || r.KPIs.PrevMRRCents == nil || *r.KPIs.PrevMRRCents != 400 {
		t.Errorf("prev = %+v", r.KPIs)
	}
}

func TestComputeRevenueReportSnapshotNeverInFuture(t *testing.T) {
	subs := []domain.LedgerSubscription{
		{ProviderID: "a", Interval: "month", IntervalCount: 1, PriceCents: 400, StartedAt: day("2026-01-01"), EndedAt: dayPtr("2026-12-20")},
	}
	r := ComputeRevenueReport(nil, subs, nil, day("2026-12-01"), day("2026-12-31"), "month", day("2026-12-10"))
	if r.Buckets[0].MRRCents != 400 || r.KPIs.ActiveSubs != 1 {
		t.Fatalf("snapshot used a future date: %+v", r.Buckets[0])
	}
}

func TestRevenueGranularity(t *testing.T) {
	for in, want := range map[string]string{"": "month", "monthly": "month", "week": "week", "Daily": "day"} {
		if got, err := RevenueGranularity(in); err != nil || got != want {
			t.Errorf("%q → %q, %v", in, got, err)
		}
	}
	if _, err := RevenueGranularity("hourly"); err == nil {
		t.Error("hourly should fail")
	}
}
