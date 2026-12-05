package domain

import (
	"strings"
	"time"
)

// LedgerPayment is one charge or refund as a payment provider reports it.
// Amounts are USD cents as the customer paid them, tax included.
type LedgerPayment struct {
	Provider       string
	ProviderID     string
	SubscriptionID string
	UserID         string
	Kind           string // LedgerKindPayment or LedgerKindRefund
	BillingReason  string
	AmountCents    int64
	TaxCents       int64
	Currency       string
	PaidAt         time.Time
	TestMode       bool
}

// Ledger payment kinds.
const (
	LedgerKindPayment = "payment"
	LedgerKindRefund  = "refund"
)

// LedgerSubscription is a provider subscription's lifecycle. A cancelled
// subscription stays active until EndedAt (the end of its paid period).
type LedgerSubscription struct {
	Provider         string
	ProviderID       string
	UserID           string
	CustomerID       string
	Status           string
	Interval         string // "month" or "year"
	IntervalCount    int
	PriceCents       int64
	StartedAt        time.Time
	CanceledAt       *time.Time
	EndedAt          *time.Time
	CurrentPeriodEnd *time.Time
	TestMode         bool
	UpdatedAt        time.Time
}

// MonthlyCents is the subscription's contribution to MRR.
func (s *LedgerSubscription) MonthlyCents() float64 {
	n := s.IntervalCount
	if n < 1 {
		n = 1
	}
	months := float64(n)
	if s.Interval == IntervalYear {
		months *= 12
	}
	return float64(s.PriceCents) / months
}

// ActiveAt reports whether the subscription counts as active at t: started,
// not ended and not cancelled. A cancelled subscription stops counting on the
// day it is cancelled even though its paid period runs on, because it will
// not renew (the same "active" the providers' dashboards show, and MRR the
// business can count on).
func (s *LedgerSubscription) ActiveAt(t time.Time) bool {
	if s.StartedAt.After(t) {
		return false
	}
	if s.CanceledAt != nil && !s.CanceledAt.After(t) {
		return false
	}
	return s.EndedAt == nil || s.EndedAt.After(t)
}

// Billing intervals and revenue granularities.
const (
	IntervalMonth    = "month"
	IntervalYear     = "year"
	GranularityDay   = "day"
	GranularityWeek  = "week"
	GranularityMonth = "month"
)

// NormalizeInterval maps provider interval names onto "month" / "year".
func NormalizeInterval(v string) string {
	v = strings.ToLower(strings.TrimSpace(v))
	switch {
	case strings.HasPrefix(v, "year"), v == "annual", v == "annually", v == "every-year":
		return IntervalYear
	default:
		return IntervalMonth
	}
}

// LedgerTimeFormat is how billing ledger timestamps are stored.
const LedgerTimeFormat = "2006-01-02 15:04:05"

// ParseStoredTime reads a users-table timestamp. Production holds Go's
// time.String() output ("2025-09-12 22:49:03.43 +0000 UTC m=+6.45") and
// plain "2006-01-02 15:04:05" values; the first 19 characters are the UTC
// date and time in both. RFC 3339 is accepted too.
func ParseStoredTime(raw string) (time.Time, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, false
	}
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t.UTC(), true
	}
	if len(raw) >= 19 {
		head := strings.Replace(raw[:19], "T", " ", 1)
		if t, err := time.ParseInLocation(LedgerTimeFormat, head, time.UTC); err == nil {
			return t, true
		}
	}
	if len(raw) >= 10 {
		if t, err := time.ParseInLocation("2006-01-02", raw[:10], time.UTC); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// RevenueReport is the admin revenue page's data for one range.
type RevenueReport struct {
	From        string          `json:"from"`
	To          string          `json:"to"`
	Granularity string          `json:"granularity"`
	Currency    string          `json:"currency"`
	KPIs        RevenueKPIs     `json:"kpis"`
	Buckets     []RevenueBucket `json:"buckets"`
	Cohorts     []RevenueCohort `json:"cohorts"`
	Sources     []RevenueSource `json:"sources"`
	LastSyncAt  string          `json:"last_sync_at,omitempty"`
}

// RevenueKPIs are the headline numbers. Prev* cover the equal-length range
// just before From; nil means there's no data that far back.
type RevenueKPIs struct {
	MRRCents       float64  `json:"mrr_cents"`
	PrevMRRCents   *float64 `json:"prev_mrr_cents"`
	ActiveSubs     int      `json:"active_subs"`
	PrevActiveSubs *int     `json:"prev_active_subs"`
	NetCents       int64    `json:"net_cents"`
	PrevNetCents   *int64   `json:"prev_net_cents"`
	Signups        int      `json:"signups"`
	Paid           int      `json:"paid"`
	TrialToPaidPct *float64 `json:"trial_to_paid_pct"`
	Churned        int      `json:"churned"`
	ChurnPct       *float64 `json:"churn_pct"`
	PrevChurnPct   *float64 `json:"prev_churn_pct"`
}

// RevenueBucket is one day, week (Monday start) or month.
type RevenueBucket struct {
	Start         string   `json:"start"`
	End           string   `json:"end"`
	GrossCents    int64    `json:"gross_cents"`
	RefundCents   int64    `json:"refund_cents"`
	NetCents      int64    `json:"net_cents"`
	TaxCents      int64    `json:"tax_cents"`
	Payments      int      `json:"payments"`
	NewSubs       int      `json:"new_subs"`
	Cancellations int      `json:"cancellations"`
	Churned       int      `json:"churned"`
	ChurnPct      *float64 `json:"churn_pct"`
	MRRCents      float64  `json:"mrr_cents"`
	ActiveYearly  int      `json:"active_yearly"`
	ActiveMonthly int      `json:"active_monthly"`
}

// RevenueCohort is the users who signed up in one bucket.
type RevenueCohort struct {
	Start        string `json:"start"`
	Signups      int    `json:"signups"`
	Paid         int    `json:"paid"`
	PaidWithin30 int    `json:"paid_within_30"`
}

// RevenueSource says how much each provider contributed to the ledger.
type RevenueSource struct {
	Provider      string `json:"provider"`
	Payments      int    `json:"payments"`
	Subscriptions int    `json:"subscriptions"`
}

// RevenueUser is the slice of a user the cohort math needs.
type RevenueUser struct {
	ID           string
	CreatedAt    time.Time
	SubscribedAt *time.Time
	Blocked      bool
}

// LedgerSyncResult reports one ledger pull per provider.
type LedgerSyncResult struct {
	Providers []LedgerSyncProvider `json:"providers"`
}

// LedgerSyncProvider is one provider's part of a ledger pull.
type LedgerSyncProvider struct {
	Provider      string `json:"provider"`
	Payments      int    `json:"payments"`
	Subscriptions int    `json:"subscriptions"`
	Error         string `json:"error,omitempty"`
}

// Admin activity feed event types.
const (
	ActivitySignup       = "signup"
	ActivitySubscription = "subscription"
	ActivityPayment      = "payment"
	ActivityRefund       = "refund"
	ActivityCancellation = "cancellation"
)

// ActivityItem is one account-level event in the admin's recent activity
// feed. It never carries budget contents.
type ActivityItem struct {
	ID          string    `json:"id"`
	Type        string    `json:"type"`
	UserID      string    `json:"userId,omitempty"`
	User        string    `json:"user"`
	Email       string    `json:"email,omitempty"`
	Timestamp   time.Time `json:"timestamp"`
	Provider    string    `json:"provider,omitempty"`
	Interval    string    `json:"interval,omitempty"`
	AmountCents *int64    `json:"amountCents,omitempty"`
	Currency    string    `json:"currency,omitempty"`
}
