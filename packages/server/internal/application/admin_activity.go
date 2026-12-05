package application

import (
	"context"
	"sort"
	"time"

	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/repository"
)

// activityUser is the display name and email of a Budgero account.
type activityUser struct {
	name, email string
	created     time.Time
	hasCreated  bool
	blocked     bool
}

// BuildRecentActivity merges sign-ups, new subscriptions, cancellations,
// payments and refunds into one newest-first feed of at most limit items.
// A first payment that comes with a new subscription is folded into the
// subscription event, so a purchase shows once.
func BuildRecentActivity(payments []domain.LedgerPayment, subs []domain.LedgerSubscription, users map[string]activityUser, limit int, now time.Time) []domain.ActivityItem {
	who := func(item *domain.ActivityItem, userID string) {
		item.UserID = userID
		if u, ok := users[userID]; ok {
			item.Email = u.email
			item.User = u.name
			if item.User == "" {
				item.User = u.email
			}
		}
	}
	out := make([]domain.ActivityItem, 0, len(users)+2*len(subs)+len(payments))
	for id, u := range users {
		if !u.hasCreated || u.blocked || u.created.After(now) {
			continue
		}
		it := domain.ActivityItem{ID: "signup:" + id, Type: domain.ActivitySignup, Timestamp: u.created}
		who(&it, id)
		out = append(out, it)
	}
	started := map[string]time.Time{}
	for i := range subs {
		s := &subs[i]
		started[s.Provider+"|"+s.ProviderID] = s.StartedAt
		price := s.PriceCents
		it := domain.ActivityItem{
			ID: "sub:" + s.Provider + ":" + s.ProviderID, Type: domain.ActivitySubscription, Timestamp: s.StartedAt,
			Provider: s.Provider, Interval: s.Interval, AmountCents: &price, Currency: "USD",
		}
		who(&it, s.UserID)
		out = append(out, it)
		if s.CanceledAt != nil {
			c := domain.ActivityItem{
				ID: "cancel:" + s.Provider + ":" + s.ProviderID, Type: domain.ActivityCancellation, Timestamp: *s.CanceledAt,
				Provider: s.Provider, Interval: s.Interval,
			}
			who(&c, s.UserID)
			out = append(out, c)
		}
	}
	for i := range payments {
		p := &payments[i]
		kind := domain.ActivityPayment
		if p.Kind == domain.LedgerKindRefund {
			kind = domain.ActivityRefund
		} else if st, ok := started[p.Provider+"|"+p.SubscriptionID]; ok {
			if d := p.PaidAt.Sub(st); d > -time.Hour && d < time.Hour {
				continue // the purchase itself: shown as the new subscription
			}
		}
		amount := p.AmountCents
		it := domain.ActivityItem{
			ID: "pay:" + p.Provider + ":" + p.ProviderID, Type: kind, Timestamp: p.PaidAt,
			Provider: p.Provider, AmountCents: &amount, Currency: p.Currency,
		}
		who(&it, p.UserID)
		out = append(out, it)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if !out[i].Timestamp.Equal(out[j].Timestamp) {
			return out[i].Timestamp.After(out[j].Timestamp)
		}
		return out[i].ID < out[j].ID
	})
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}

const recentActivityLimit = 20

// withLedger adds what the billing ledger knows to the dashboard stats:
// current MRR and renewing subscriptions across every provider, and the
// recent activity feed. Without a ledger the stats are returned unchanged.
func (s *AdminService) withLedger(ctx context.Context, stats *repository.AdminStats) {
	if s.queries == nil || stats == nil {
		return
	}
	l, err := s.loadLedger(ctx)
	if err != nil {
		return
	}
	users := make(map[string]activityUser, len(l.users))
	for i := range l.users {
		r := &l.users[i]
		u := activityUser{name: r.Name, email: r.Email, blocked: r.IsBlocked}
		if t, ok := domain.ParseStoredTime(r.CreatedAtRaw); ok {
			u.created, u.hasCreated = t, true
		}
		users[r.ID] = u
	}
	now := time.Now()
	stats.RecentActivity = BuildRecentActivity(l.payments, l.subs, users, recentActivityLimit, now)
	if len(l.subs) > 0 {
		st := revenueState{payments: l.payments, subs: l.subs}
		mrr, yearly, monthly := st.snapshot(now)
		stats.LedgerMRRCents = &mrr
		active := int64(yearly + monthly)
		stats.ActiveSubscriptions = &active
	}
}
