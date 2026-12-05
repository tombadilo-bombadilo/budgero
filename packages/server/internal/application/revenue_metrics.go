package application

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"budgero-server/internal/domain"
)

// RevenueGranularity normalizes "day|week|month" (and the analytics names
// "daily|weekly|monthly") to "day", "week" or "month".
func RevenueGranularity(v string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "", domain.GranularityMonth, "monthly":
		return domain.GranularityMonth, nil
	case domain.GranularityWeek, "weekly":
		return domain.GranularityWeek, nil
	case domain.GranularityDay, "daily":
		return domain.GranularityDay, nil
	}
	return "", fmt.Errorf("granularity must be day, week or month")
}

func bucketStart(t time.Time, g string) time.Time {
	d := utcDay(t)
	switch g {
	case domain.GranularityWeek:
		return d.AddDate(0, 0, -((int(d.Weekday()) + 6) % 7))
	case domain.GranularityMonth:
		return time.Date(d.Year(), d.Month(), 1, 0, 0, 0, 0, time.UTC)
	}
	return d
}

func nextBucket(t time.Time, g string) time.Time {
	switch g {
	case domain.GranularityWeek:
		return t.AddDate(0, 0, 7)
	case domain.GranularityMonth:
		return t.AddDate(0, 1, 0)
	}
	return t.AddDate(0, 0, 1)
}

// revenueState answers point-in-time questions over the ledger.
type revenueState struct {
	payments []domain.LedgerPayment
	subs     []domain.LedgerSubscription
}

func (r *revenueState) snapshot(t time.Time) (mrr float64, yearly, monthly int) {
	for i := range r.subs {
		s := &r.subs[i]
		if !s.ActiveAt(t) {
			continue
		}
		mrr += s.MonthlyCents()
		if s.Interval == domain.IntervalYear {
			yearly++
		} else {
			monthly++
		}
	}
	return mrr, yearly, monthly
}

func (r *revenueState) money(from, to time.Time) (gross, refunds, tax int64, n int) {
	for i := range r.payments {
		p := &r.payments[i]
		if p.PaidAt.Before(from) || !p.PaidAt.Before(to) {
			continue
		}
		if p.Kind == domain.LedgerKindRefund {
			refunds += p.AmountCents
			continue
		}
		gross += p.AmountCents
		tax += p.TaxCents
		n++
	}
	return gross, refunds, tax, n
}

func inRange(t *time.Time, from, to time.Time) bool {
	return t != nil && !t.Before(from) && t.Before(to)
}

// subFlow counts subscriptions that started, were cancelled and ended in
// [from, to), plus those active at from.
func (r *revenueState) subFlow(from, to time.Time) (started, canceled, ended, activeAtStart int) {
	for i := range r.subs {
		s := &r.subs[i]
		st := s.StartedAt
		if inRange(&st, from, to) {
			started++
		}
		if inRange(s.CanceledAt, from, to) {
			canceled++
		}
		if inRange(s.EndedAt, from, to) {
			ended++
		}
		if s.ActiveAt(from.Add(-time.Nanosecond)) {
			activeAtStart++
		}
	}
	return
}

func (r *revenueState) earliest() *time.Time {
	var first *time.Time
	for i := range r.payments {
		if t := r.payments[i].PaidAt; first == nil || t.Before(*first) {
			first = &t
		}
	}
	for i := range r.subs {
		if t := r.subs[i].StartedAt; first == nil || t.Before(*first) {
			first = &t
		}
	}
	return first
}

func pct(a, b int) *float64 {
	if b <= 0 {
		return nil
	}
	v := 100 * float64(a) / float64(b)
	return &v
}

// ComputeRevenueReport builds the admin revenue page for the UTC days
// from..to (inclusive) at the given granularity. Test-mode rows must
// already be filtered out by the caller (or deliberately kept for QA).
// Snapshots (MRR, active subscriptions) are taken at each bucket's end,
// never later than now.
func ComputeRevenueReport(payments []domain.LedgerPayment, subs []domain.LedgerSubscription, users []domain.RevenueUser, from, to time.Time, granularity string, now time.Time) *domain.RevenueReport {
	from, to, now = utcDay(from), utcDay(to), now.UTC()
	end := to.AddDate(0, 0, 1) // exclusive
	st := &revenueState{payments: payments, subs: subs}
	at := func(t time.Time) time.Time {
		if t.After(now) {
			return now
		}
		return t
	}

	out := &domain.RevenueReport{
		From: from.Format("2006-01-02"), To: to.Format("2006-01-02"),
		Granularity: granularity, Currency: "USD",
		Buckets: []domain.RevenueBucket{}, Cohorts: []domain.RevenueCohort{}, Sources: []domain.RevenueSource{},
	}

	// Buckets: the first may start before from (a week or month that
	// contains it); its money and flows are still clipped to [from, end).
	for b := bucketStart(from, granularity); b.Before(end); b = nextBucket(b, granularity) {
		nb := nextBucket(b, granularity)
		lo, hi := b, nb
		if lo.Before(from) {
			lo = from
		}
		if hi.After(end) {
			hi = end
		}
		gross, refunds, tax, n := st.money(lo, hi)
		started, canceled, ended, active := st.subFlow(lo, hi)
		mrr, yearly, monthly := st.snapshot(at(hi.Add(-time.Nanosecond)))
		out.Buckets = append(out.Buckets, domain.RevenueBucket{
			Start: b.Format("2006-01-02"), End: nb.AddDate(0, 0, -1).Format("2006-01-02"),
			GrossCents: gross, RefundCents: refunds, NetCents: gross - refunds, TaxCents: tax, Payments: n,
			NewSubs: started, Cancellations: canceled, Churned: ended, ChurnPct: pct(canceled, active),
			MRRCents: mrr, ActiveYearly: yearly, ActiveMonthly: monthly,
		})
	}

	// KPIs over the whole range and the equal-length range before it.
	k := &out.KPIs
	mrr, y, m := st.snapshot(at(end.Add(-time.Nanosecond)))
	k.MRRCents, k.ActiveSubs = mrr, y+m
	gross, refunds, _, _ := st.money(from, end)
	k.NetCents = gross - refunds
	// Churn counts cancellations: a cancelled subscription stops counting as
	// active the day it is cancelled (see LedgerSubscription.ActiveAt).
	_, canceled, _, activeAtFrom := st.subFlow(from, end)
	k.Churned, k.ChurnPct = canceled, pct(canceled, activeAtFrom)
	if first := st.earliest(); first != nil && first.Before(from) {
		length := end.Sub(from)
		pFrom := from.Add(-length)
		pm, py, pmo := st.snapshot(from.Add(-time.Nanosecond))
		pa := py + pmo
		pg, pr, _, _ := st.money(pFrom, from)
		pn := pg - pr
		_, pc, _, pact := st.subFlow(pFrom, from)
		k.PrevMRRCents, k.PrevActiveSubs, k.PrevNetCents, k.PrevChurnPct = &pm, &pa, &pn, pct(pc, pact)
	}

	// Cohorts by sign-up bucket. A user paid if a ledger subscription points
	// at them or users.subscribed_at is set; the earliest of the two is the
	// first payment date.
	firstPaid := map[string]time.Time{}
	note := func(id string, t time.Time) {
		if id == "" {
			return
		}
		if cur, ok := firstPaid[id]; !ok || t.Before(cur) {
			firstPaid[id] = t
		}
	}
	for i := range subs {
		note(subs[i].UserID, subs[i].StartedAt)
	}
	for i := range users {
		if users[i].SubscribedAt != nil {
			note(users[i].ID, *users[i].SubscribedAt)
		}
	}
	cohorts := map[string]*domain.RevenueCohort{}
	for b := bucketStart(from, granularity); b.Before(end); b = nextBucket(b, granularity) {
		key := b.Format("2006-01-02")
		c := &domain.RevenueCohort{Start: key}
		cohorts[key] = c
		out.Cohorts = append(out.Cohorts, domain.RevenueCohort{Start: key})
	}
	for i := range users {
		u := &users[i]
		if u.Blocked || u.CreatedAt.IsZero() || u.CreatedAt.Before(from) || !u.CreatedAt.Before(end) {
			continue
		}
		c := cohorts[bucketStart(u.CreatedAt, granularity).Format("2006-01-02")]
		if c == nil {
			continue
		}
		c.Signups++
		k.Signups++
		if paidAt, ok := firstPaid[u.ID]; ok {
			c.Paid++
			k.Paid++
			if paidAt.Sub(u.CreatedAt) <= 30*24*time.Hour {
				c.PaidWithin30++
			}
		}
	}
	for i := range out.Cohorts {
		out.Cohorts[i] = *cohorts[out.Cohorts[i].Start]
	}
	k.TrialToPaidPct = pct(k.Paid, k.Signups)

	// Per-provider row counts, so the page can say where the numbers came from.
	src := map[string]*domain.RevenueSource{}
	get := func(p string) *domain.RevenueSource {
		if src[p] == nil {
			src[p] = &domain.RevenueSource{Provider: p}
		}
		return src[p]
	}
	for i := range payments {
		get(payments[i].Provider).Payments++
	}
	for i := range subs {
		get(subs[i].Provider).Subscriptions++
	}
	for _, s := range src {
		out.Sources = append(out.Sources, *s)
	}
	sort.Slice(out.Sources, func(i, j int) bool { return out.Sources[i].Provider < out.Sources[j].Provider })
	return out
}
