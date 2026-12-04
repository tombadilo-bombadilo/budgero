package lemonsqueezy

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"budgero-server/internal/domain"
)

// LedgerAPIBase is the API host the ledger pull uses; tests point it at a fake.
var LedgerAPIBase = "https://api.lemonsqueezy.com"

// RateLimitError means Lemon Squeezy (or Cloudflare in front of it) refused
// with 429; the caller should stop and try again much later.
type RateLimitError struct{ Body string }

func (e *RateLimitError) Error() string { return "lemon squeezy rate limited (429)" }

type ledgerPage struct {
	Data []struct {
		ID         string          `json:"id"`
		Attributes json.RawMessage `json:"attributes"`
	} `json:"data"`
	Links struct {
		Next *string `json:"next"`
	} `json:"links"`
}

// listAll pages through a list endpoint, waiting pause between requests.
// Any non-200 stops the pull: nothing is retried here.
func (c *Client) listAll(ctx context.Context, path string, pause time.Duration, visit func(id string, attrs json.RawMessage) error) error {
	next := LedgerAPIBase + path
	first := true
	for next != "" {
		if !first && pause > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(pause):
			}
		}
		first = false
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, next, http.NoBody)
		if err != nil {
			return err
		}
		req.Header.Set("Accept", "application/vnd.api+json")
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
		req.Header.Set("User-Agent", "budgero-server/ledger")
		resp, err := c.httpClient.Do(req)
		if err != nil {
			return fmt.Errorf("lemon squeezy %s: %w", path, err)
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		_ = resp.Body.Close()
		if resp.StatusCode == http.StatusTooManyRequests {
			return &RateLimitError{Body: string(body)}
		}
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("lemon squeezy %s: status %d", path, resp.StatusCode)
		}
		var page ledgerPage
		if err := json.Unmarshal(body, &page); err != nil {
			return fmt.Errorf("lemon squeezy %s: decode: %w", path, err)
		}
		for _, d := range page.Data {
			if err := visit(d.ID, d.Attributes); err != nil {
				return err
			}
		}
		next = ""
		if page.Links.Next != nil && *page.Links.Next != "" {
			next = *page.Links.Next
			// Keep following on the configured host (tests rewrite it).
			if u, err := url.Parse(next); err == nil {
				if base, err := url.Parse(LedgerAPIBase); err == nil {
					u.Scheme, u.Host = base.Scheme, base.Host
					next = u.String()
				}
			}
		}
	}
	return nil
}

type lsInvoice struct {
	StoreID           int     `json:"store_id"`
	SubscriptionID    int64   `json:"subscription_id"`
	CustomerID        int64   `json:"customer_id"`
	BillingReason     string  `json:"billing_reason"`
	Status            string  `json:"status"`
	Refunded          bool    `json:"refunded"`
	TotalUSD          float64 `json:"total_usd"`
	TaxUSD            float64 `json:"tax_usd"`
	RefundedAmountUSD float64 `json:"refunded_amount_usd"`
	CreatedAt         string  `json:"created_at"`
	UpdatedAt         string  `json:"updated_at"`
	RefundedAt        *string `json:"refunded_at"`
	TestMode          bool    `json:"test_mode"`
}

type lsSubscription struct {
	StoreID    int     `json:"store_id"`
	CustomerID int64   `json:"customer_id"`
	VariantID  int64   `json:"variant_id"`
	Status     string  `json:"status"`
	Cancelled  bool    `json:"cancelled"`
	CreatedAt  string  `json:"created_at"`
	UpdatedAt  string  `json:"updated_at"`
	RenewsAt   *string `json:"renews_at"`
	EndsAt     *string `json:"ends_at"`
	TestMode   bool    `json:"test_mode"`
}

// Invoice statuses that moved money, and subscription statuses that end access.
var ledgerInvoiceStatuses = map[string]bool{"paid": true, "refunded": true, "partial_refund": true}

const (
	lsSubCancelled = "cancelled"
	lsSubExpired   = "expired"
	lsSubUnpaid    = "unpaid"
)

type lsVariant struct {
	Interval      string `json:"interval"`
	IntervalCount int    `json:"interval_count"`
}

// usdCents reads a *_usd field. Lemon Squeezy reports them in cents.
func usdCents(v float64) int64 { return int64(math.Round(v)) }

func lsTime(s string) time.Time {
	t, err := parseLemonSqueezyTime(s)
	if err != nil {
		return time.Time{}
	}
	return t.UTC()
}

func lsTimePtr(s *string) *time.Time {
	if s == nil || *s == "" {
		return nil
	}
	t := lsTime(*s)
	if t.IsZero() {
		return nil
	}
	return &t
}

// Ledger pulls every subscription invoice, subscription and variant from
// Lemon Squeezy, waiting pause between requests. Subscriptions carry the
// latest paid amount as their price. User IDs are left empty; the caller
// maps them.
func (c *Client) Ledger(ctx context.Context, pause time.Duration) ([]domain.LedgerPayment, []domain.LedgerSubscription, error) {
	storeID, _ := strconv.Atoi(c.storeID)
	inStore := func(id int) bool { return storeID == 0 || id == storeID }

	variants := map[string]lsVariant{}
	if err := c.listAll(ctx, "/v1/variants?page[size]=100", pause, func(id string, raw json.RawMessage) error {
		var v lsVariant
		if err := json.Unmarshal(raw, &v); err == nil {
			variants[id] = v
		}
		return nil
	}); err != nil {
		return nil, nil, err
	}

	var payments []domain.LedgerPayment
	type lastPaid struct {
		at    time.Time
		cents int64
		prev  time.Time
	}
	latest := map[string]*lastPaid{}
	if err := waitThen(ctx, pause); err != nil {
		return nil, nil, err
	}
	if err := c.listAll(ctx, "/v1/subscription-invoices?page[size]=100", pause, func(id string, raw json.RawMessage) error {
		var inv lsInvoice
		decoded := json.Unmarshal(raw, &inv) == nil
		if !decoded || !inStore(inv.StoreID) || !ledgerInvoiceStatuses[strings.ToLower(inv.Status)] {
			return nil
		}
		subID := strconv.FormatInt(inv.SubscriptionID, 10)
		paidAt := lsTime(inv.CreatedAt)
		payments = append(payments, domain.LedgerPayment{
			Provider: domain.PaymentProviderLemonSqueezy, ProviderID: id, SubscriptionID: subID,
			Kind: domain.LedgerKindPayment, BillingReason: inv.BillingReason,
			AmountCents: usdCents(inv.TotalUSD), TaxCents: usdCents(inv.TaxUSD), Currency: "USD",
			PaidAt: paidAt, TestMode: inv.TestMode,
		})
		if refunded := usdCents(inv.RefundedAmountUSD); refunded > 0 || inv.Refunded {
			if refunded == 0 {
				refunded = usdCents(inv.TotalUSD)
			}
			at := lsTime(inv.UpdatedAt)
			if r := lsTimePtr(inv.RefundedAt); r != nil {
				at = *r
			}
			payments = append(payments, domain.LedgerPayment{
				Provider: domain.PaymentProviderLemonSqueezy, ProviderID: id + ":refund", SubscriptionID: subID,
				Kind: domain.LedgerKindRefund, BillingReason: inv.BillingReason,
				AmountCents: refunded, Currency: "USD", PaidAt: at, TestMode: inv.TestMode,
			})
		}
		l := latest[subID]
		if l == nil {
			latest[subID] = &lastPaid{at: paidAt, cents: usdCents(inv.TotalUSD)}
		} else {
			if paidAt.After(l.at) {
				l.prev, l.at, l.cents = l.at, paidAt, usdCents(inv.TotalUSD)
			} else if l.prev.IsZero() || paidAt.After(l.prev) {
				l.prev = paidAt
			}
		}
		return nil
	}); err != nil {
		return nil, nil, err
	}

	var subs []domain.LedgerSubscription
	if err := waitThen(ctx, pause); err != nil {
		return nil, nil, err
	}
	if err := c.listAll(ctx, "/v1/subscriptions?page[size]=100", pause, func(id string, raw json.RawMessage) error {
		var s lsSubscription
		decoded := json.Unmarshal(raw, &s) == nil
		if !decoded || !inStore(s.StoreID) {
			return nil
		}
		v := variants[strconv.FormatInt(s.VariantID, 10)]
		interval, count := domain.NormalizeInterval(v.Interval), v.IntervalCount
		var price int64
		if l := latest[id]; l != nil {
			price = l.cents
			if v.Interval == "" && !l.prev.IsZero() {
				// No variant info: infer the cadence from the gap between charges.
				if l.at.Sub(l.prev) > 200*24*time.Hour {
					interval = "year"
				}
			}
		}
		if count < 1 {
			count = 1
		}
		status := strings.ToLower(s.Status)
		sub := domain.LedgerSubscription{
			Provider: domain.PaymentProviderLemonSqueezy, ProviderID: id,
			CustomerID: strconv.FormatInt(s.CustomerID, 10), Status: status,
			Interval: interval, IntervalCount: count, PriceCents: price,
			StartedAt: lsTime(s.CreatedAt), CurrentPeriodEnd: lsTimePtr(s.RenewsAt),
			TestMode: s.TestMode, UpdatedAt: lsTime(s.UpdatedAt),
		}
		if s.Cancelled || status == lsSubCancelled || status == lsSubExpired {
			// Lemon Squeezy keeps no cancellation date: updated_at is the
			// closest we get.
			upd := sub.UpdatedAt
			sub.CanceledAt = &upd
			sub.EndedAt = lsTimePtr(s.EndsAt)
			if sub.EndedAt == nil && status == lsSubExpired {
				sub.EndedAt = &upd
			}
		}
		if status == lsSubUnpaid && sub.EndedAt == nil {
			upd := sub.UpdatedAt
			sub.EndedAt = &upd
		}
		subs = append(subs, sub)
		return nil
	}); err != nil {
		return nil, nil, err
	}
	return payments, subs, nil
}

func waitThen(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return nil
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}
