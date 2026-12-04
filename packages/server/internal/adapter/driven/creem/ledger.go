package creem

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"budgero-server/internal/domain"
)

const modeTest = "test"

type ledgerTransaction struct {
	ID             string `json:"id"`
	AmountPaid     *int64 `json:"amount_paid"`
	Amount         int64  `json:"amount"`
	TaxAmount      int64  `json:"tax_amount"`
	Currency       string `json:"currency"`
	Type           string `json:"type"`
	Status         string `json:"status"`
	RefundedAmount *int64 `json:"refunded_amount"`
	Subscription   string `json:"subscription"`
	Customer       string `json:"customer"`
	Description    string `json:"description"`
	CreatedAt      millis `json:"created_at"`
	Mode           string `json:"mode"`
}

type ledgerSubscription struct {
	ID                   string                 `json:"id"`
	Status               string                 `json:"status"`
	Product              productRef             `json:"product"`
	Customer             customerRef            `json:"customer"`
	CurrentPeriodEndDate *time.Time             `json:"current_period_end_date"`
	CanceledAt           *time.Time             `json:"canceled_at"`
	CreatedAt            time.Time              `json:"created_at"`
	UpdatedAt            *time.Time             `json:"updated_at"`
	Metadata             map[string]interface{} `json:"metadata"`
	Mode                 string                 `json:"mode"`
}

type ledgerPagination struct {
	NextPage *int `json:"next_page"`
}

// searchAll pages through a Creem /search endpoint.
func searchAll[T any](ctx context.Context, c *Client, path string, pause time.Duration) ([]T, error) {
	var all []T
	page := 1
	for {
		var out struct {
			Items      []T              `json:"items"`
			Pagination ledgerPagination `json:"pagination"`
		}
		q := url.Values{"page_size": {"100"}, "page_number": {strconv.Itoa(page)}}
		if err := c.do(ctx, http.MethodGet, path, q, nil, &out); err != nil {
			return nil, err
		}
		all = append(all, out.Items...)
		if out.Pagination.NextPage == nil || *out.Pagination.NextPage <= page || len(out.Items) == 0 {
			return all, nil
		}
		page = *out.Pagination.NextPage
		if pause > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(pause):
			}
		}
	}
}

// Ledger pulls every transaction and subscription. Subscriptions carry
// metadata.user_id as UserID when the checkout set it.
func (c *Client) Ledger(ctx context.Context, pause time.Duration) ([]domain.LedgerPayment, []domain.LedgerSubscription, error) {
	txns, err := searchAll[ledgerTransaction](ctx, c, "/v1/transactions/search", pause)
	if err != nil {
		return nil, nil, err
	}
	payments := make([]domain.LedgerPayment, 0, len(txns))
	for i := range txns {
		t := &txns[i]
		if t.Status != "paid" && t.Status != "refunded" && t.Status != "partialRefund" && t.Status != "partial_refund" {
			continue
		}
		paid := t.Amount
		if t.AmountPaid != nil {
			paid = *t.AmountPaid
		}
		test := t.Mode == modeTest
		payments = append(payments, domain.LedgerPayment{
			Provider: domain.PaymentProviderCreem, ProviderID: t.ID, SubscriptionID: t.Subscription,
			Kind: domain.LedgerKindPayment, BillingReason: t.Description,
			AmountCents: paid, TaxCents: t.TaxAmount, Currency: currencyOr(t.Currency),
			PaidAt: t.CreatedAt.UTC(), TestMode: test,
		})
		if t.RefundedAmount != nil && *t.RefundedAmount > 0 {
			// The API gives no refund date; the charge date is the best we have.
			payments = append(payments, domain.LedgerPayment{
				Provider: domain.PaymentProviderCreem, ProviderID: t.ID + ":refund", SubscriptionID: t.Subscription,
				Kind: domain.LedgerKindRefund, BillingReason: t.Description,
				AmountCents: *t.RefundedAmount, Currency: currencyOr(t.Currency),
				PaidAt: t.CreatedAt.UTC(), TestMode: test,
			})
		}
	}

	if pause > 0 {
		select {
		case <-ctx.Done():
			return nil, nil, ctx.Err()
		case <-time.After(pause):
		}
	}
	raw, err := searchAll[ledgerSubscription](ctx, c, "/v1/subscriptions/search", pause)
	if err != nil {
		return nil, nil, err
	}
	subs := make([]domain.LedgerSubscription, 0, len(raw))
	for i := range raw {
		subs = append(subs, ledgerSub(&raw[i]))
	}
	return payments, subs, nil
}

func currencyOr(c string) string {
	if c == "" {
		return "USD"
	}
	return c
}

func ledgerSub(s *ledgerSubscription) domain.LedgerSubscription {
	interval, count := intervalMonth, 1
	var price int64
	if p := s.Product.Product; p != nil {
		if iv, n := p.Interval(); iv != "" {
			interval, count = iv, n
		}
		price = int64(p.Price)
	}
	updated := s.CreatedAt
	if s.UpdatedAt != nil {
		updated = *s.UpdatedAt
	}
	userID, _ := s.Metadata["user_id"].(string)
	out := domain.LedgerSubscription{
		Provider: domain.PaymentProviderCreem, ProviderID: s.ID, UserID: userID,
		CustomerID: s.Customer.ID, Status: s.Status, Interval: interval, IntervalCount: count,
		PriceCents: price, StartedAt: s.CreatedAt.UTC(), CurrentPeriodEnd: utcPtr(s.CurrentPeriodEndDate),
		TestMode: s.Mode == modeTest, UpdatedAt: updated.UTC(),
	}
	switch s.Status {
	case statusScheduledCancel:
		out.CanceledAt = utcPtr(s.CanceledAt)
		if out.CanceledAt == nil {
			out.CanceledAt = &out.UpdatedAt
		}
		out.EndedAt = utcPtr(s.CurrentPeriodEndDate)
	case statusCanceled, statusExpired:
		out.CanceledAt = utcPtr(s.CanceledAt)
		if out.CanceledAt == nil {
			out.CanceledAt = &out.UpdatedAt
		}
		// A scheduled cancel turns "canceled" when the period runs out, so
		// the last update is when access ended.
		end := out.UpdatedAt
		out.EndedAt = &end
	}
	return out
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}
