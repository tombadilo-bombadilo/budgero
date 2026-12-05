package application

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"time"

	"budgero-server/internal/adapter/driven/creem"
	"budgero-server/internal/adapter/driven/lemonsqueezy"
	"budgero-server/internal/adapter/driven/sqlite/sqlc"
	"budgero-server/internal/domain"

	"github.com/rs/zerolog/log"
)

// ledgerSource pulls one provider's full payment history (Lemon Squeezy and
// Creem).
type ledgerSource struct {
	provider string
	pull     func(ctx context.Context, pause time.Duration) ([]domain.LedgerPayment, []domain.LedgerSubscription, error)
}

// ledgerPause spaces out provider API requests. Lemon Squeezy sits behind
// Cloudflare, which blocks bursts for minutes.
var ledgerPause = 3 * time.Second

var ledgerMu sync.Mutex

func (s *AdminService) ledgerSources() []ledgerSource {
	var out []ledgerSource
	if s.lsClient != nil {
		out = append(out, ledgerSource{domain.PaymentProviderLemonSqueezy, s.lsClient.Ledger})
	}
	if p, ok := s.providers[domain.PaymentProviderCreem].(*creem.PaymentProvider); ok {
		out = append(out, ledgerSource{domain.PaymentProviderCreem, p.Client().Ledger})
	}
	return out
}

func ledgerTime(t time.Time) string { return t.UTC().Format(domain.LedgerTimeFormat) }

func ledgerTimePtr(t *time.Time) sql.NullString {
	if t == nil || t.IsZero() {
		return sql.NullString{}
	}
	return sql.NullString{String: ledgerTime(*t), Valid: true}
}

func nullID(id string) sql.NullString {
	return sql.NullString{String: id, Valid: id != ""}
}

// userIndex maps provider subscription and customer IDs to Budgero users.
type userIndex struct {
	bySub, byCustomer map[string]string
	known             map[string]bool
}

func (s *AdminService) loadUserIndex(ctx context.Context) (*userIndex, []sqlc.ListRevenueUsersRow, error) {
	rows, err := s.queries.ListRevenueUsers(ctx)
	if err != nil {
		return nil, nil, err
	}
	idx := &userIndex{bySub: map[string]string{}, byCustomer: map[string]string{}, known: map[string]bool{}}
	for i := range rows {
		r := &rows[i]
		prov := r.PaymentProvider
		if prov == "" {
			prov = domain.PaymentProviderLemonSqueezy
		}
		if r.SubscriptionID != "" {
			idx.bySub[prov+"|"+r.SubscriptionID] = r.ID
		}
		if r.CustomerID != "" {
			idx.byCustomer[prov+"|"+r.CustomerID] = r.ID
		}
		idx.known[r.ID] = true
	}
	return idx, rows, nil
}

func (idx *userIndex) user(provider, metaUserID, subID, customerID string) string {
	if metaUserID != "" && idx.known[metaUserID] {
		return metaUserID
	}
	if id := idx.bySub[provider+"|"+subID]; id != "" {
		return id
	}
	return idx.byCustomer[provider+"|"+customerID]
}

// SyncBillingLedger pulls every configured provider's payments and
// subscriptions and upserts them. A provider that fails (429 included) is
// skipped until the next run; the others still sync.
func (s *AdminService) SyncBillingLedger(ctx context.Context) (*domain.LedgerSyncResult, error) {
	if s.queries == nil {
		return nil, errors.New("billing ledger: queries not configured")
	}
	if !ledgerMu.TryLock() {
		return nil, errors.New("billing ledger: a sync is already running")
	}
	defer ledgerMu.Unlock()

	res := &domain.LedgerSyncResult{Providers: []domain.LedgerSyncProvider{}}
	for _, src := range s.ledgerSources() {
		pr := domain.LedgerSyncProvider{Provider: src.provider}
		payments, subs, err := src.pull(ctx, ledgerPause)
		if err == nil {
			err = s.storeLedger(ctx, src.provider, payments, subs)
		}
		if err != nil {
			var rl *lemonsqueezy.RateLimitError
			if errors.As(err, &rl) {
				log.Warn().Str("provider", src.provider).Msg("Billing ledger sync rate limited; retrying next run")
			} else {
				log.Warn().Err(err).Str("provider", src.provider).Msg("Billing ledger sync failed")
			}
			pr.Error = err.Error()
		} else {
			pr.Payments, pr.Subscriptions = len(payments), len(subs)
		}
		res.Providers = append(res.Providers, pr)
	}
	return res, nil
}

func (s *AdminService) storeLedger(ctx context.Context, provider string, payments []domain.LedgerPayment, subs []domain.LedgerSubscription) error {
	idx, _, err := s.loadUserIndex(ctx)
	if err != nil {
		return fmt.Errorf("load users: %w", err)
	}
	subUser := map[string]string{}
	subCustomer := map[string]string{}
	now := time.Now().UTC()
	for i := range subs {
		sub := &subs[i]
		if sub.StartedAt.IsZero() {
			continue
		}
		uid := idx.user(provider, sub.UserID, sub.ProviderID, sub.CustomerID)
		subUser[sub.ProviderID] = uid
		subCustomer[sub.ProviderID] = sub.CustomerID
		updated := sub.UpdatedAt
		if updated.IsZero() {
			updated = now
		}
		if err := s.queries.UpsertBillingSubscription(ctx, sqlc.UpsertBillingSubscriptionParams{
			Provider: provider, ProviderID: sub.ProviderID, UserID: nullID(uid), CustomerID: sub.CustomerID,
			Status: sub.Status, Interval: domain.NormalizeInterval(sub.Interval), IntervalCount: int64(max(sub.IntervalCount, 1)),
			PriceCents: sub.PriceCents, StartedAt: ledgerTime(sub.StartedAt),
			CanceledAt: ledgerTimePtr(sub.CanceledAt), EndedAt: ledgerTimePtr(sub.EndedAt),
			CurrentPeriodEnd: ledgerTimePtr(sub.CurrentPeriodEnd), TestMode: sub.TestMode, UpdatedAt: ledgerTime(updated),
		}); err != nil {
			return fmt.Errorf("store subscription %s: %w", sub.ProviderID, err)
		}
	}
	for i := range payments {
		p := &payments[i]
		if p.PaidAt.IsZero() {
			continue
		}
		uid := subUser[p.SubscriptionID]
		if uid == "" {
			uid = idx.user(provider, p.UserID, p.SubscriptionID, subCustomer[p.SubscriptionID])
		}
		if err := s.queries.UpsertBillingPayment(ctx, sqlc.UpsertBillingPaymentParams{
			Provider: provider, ProviderID: p.ProviderID, SubscriptionID: p.SubscriptionID, UserID: nullID(uid),
			Kind: p.Kind, BillingReason: p.BillingReason, AmountCents: p.AmountCents, TaxCents: p.TaxCents,
			Currency: currencyOrUSD(p.Currency), PaidAt: ledgerTime(p.PaidAt), TestMode: p.TestMode,
		}); err != nil {
			return fmt.Errorf("store payment %s: %w", p.ProviderID, err)
		}
	}
	return nil
}

func currencyOrUSD(c string) string {
	if c == "" {
		return "USD"
	}
	return c
}

func parseLedgerTime(s string) time.Time {
	t, _ := domain.ParseStoredTime(s)
	return t
}

func parseLedgerTimePtr(s sql.NullString) *time.Time {
	if !s.Valid {
		return nil
	}
	t, ok := domain.ParseStoredTime(s.String)
	if !ok {
		return nil
	}
	return &t
}

// GetRevenueReport loads the ledger and users and computes the report.
func (s *AdminService) GetRevenueReport(ctx context.Context, from, to time.Time, granularity string) (*domain.RevenueReport, error) {
	if s.queries == nil {
		return nil, errors.New("billing ledger: queries not configured")
	}
	g, err := RevenueGranularity(granularity)
	if err != nil {
		return nil, err
	}
	l, err := s.loadLedger(ctx)
	if err != nil {
		return nil, err
	}
	return ComputeRevenueReport(l.payments, l.subs, l.revenueUsers(), from, to, g, time.Now()), nil
}

// ledgerData is the billing ledger plus the users it refers to, test-mode
// rows dropped unless BILLING_LEDGER_INCLUDE_TEST is set.
type ledgerData struct {
	payments []domain.LedgerPayment
	subs     []domain.LedgerSubscription
	users    []sqlc.ListRevenueUsersRow
}

// revenueUsers is users with a readable created_at, for cohort math.
func (l *ledgerData) revenueUsers() []domain.RevenueUser {
	users := make([]domain.RevenueUser, 0, len(l.users))
	for i := range l.users {
		r := &l.users[i]
		created, ok := domain.ParseStoredTime(r.CreatedAtRaw)
		if !ok {
			continue
		}
		u := domain.RevenueUser{ID: r.ID, CreatedAt: created, Blocked: r.IsBlocked}
		if t, ok := domain.ParseStoredTime(r.SubscribedAtRaw); ok {
			u.SubscribedAt = &t
		}
		users = append(users, u)
	}
	return users
}

func (s *AdminService) loadLedger(ctx context.Context) (*ledgerData, error) {
	if s.queries == nil {
		return nil, errors.New("billing ledger: queries not configured")
	}
	includeTest := s.cfg != nil && s.cfg.Billing.LedgerIncludeTest

	payRows, err := s.queries.ListBillingPayments(ctx)
	if err != nil {
		return nil, fmt.Errorf("list payments: %w", err)
	}
	payments := make([]domain.LedgerPayment, 0, len(payRows))
	for i := range payRows {
		r := &payRows[i]
		if r.TestMode && !includeTest {
			continue
		}
		payments = append(payments, domain.LedgerPayment{
			Provider: r.Provider, ProviderID: r.ProviderID, SubscriptionID: r.SubscriptionID, UserID: r.UserID.String,
			Kind: r.Kind, BillingReason: r.BillingReason, AmountCents: r.AmountCents, TaxCents: r.TaxCents,
			Currency: r.Currency, PaidAt: parseLedgerTime(r.PaidAt), TestMode: r.TestMode,
		})
	}
	subRows, err := s.queries.ListBillingSubscriptions(ctx)
	if err != nil {
		return nil, fmt.Errorf("list subscriptions: %w", err)
	}
	subs := make([]domain.LedgerSubscription, 0, len(subRows))
	for i := range subRows {
		r := &subRows[i]
		if r.TestMode && !includeTest {
			continue
		}
		subs = append(subs, domain.LedgerSubscription{
			Provider: r.Provider, ProviderID: r.ProviderID, UserID: r.UserID.String, CustomerID: r.CustomerID,
			Status: r.Status, Interval: r.Interval, IntervalCount: int(r.IntervalCount), PriceCents: r.PriceCents,
			StartedAt: parseLedgerTime(r.StartedAt), CanceledAt: parseLedgerTimePtr(r.CanceledAt),
			EndedAt: parseLedgerTimePtr(r.EndedAt), CurrentPeriodEnd: parseLedgerTimePtr(r.CurrentPeriodEnd),
			TestMode: r.TestMode, UpdatedAt: parseLedgerTime(r.UpdatedAt),
		})
	}
	_, userRows, err := s.loadUserIndex(ctx)
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}
	return &ledgerData{payments: payments, subs: subs, users: userRows}, nil
}
