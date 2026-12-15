package creem

import (
	"bytes"
	"encoding/json"
	"strconv"
	"time"

	"budgero-server/internal/domain"
)

// Creem subscription statuses.
const (
	statusActive          = "active"
	statusTrialing        = "trialing"
	statusScheduledCancel = "scheduled_cancel"
	statusPastDue         = "past_due"
	statusUnpaid          = "unpaid"
	statusPaused          = "paused"
	statusCanceled        = "canceled"
	statusExpired         = "expired"
)

// Product is a Creem product; each plan (monthly, yearly) is its own product.
type Product struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Description   string `json:"description"`
	Price         int    `json:"price"`
	Currency      string `json:"currency"`
	BillingType   string `json:"billing_type"`   // onetime | recurring
	BillingPeriod string `json:"billing_period"` // every-month | every-year | …
	Status        string `json:"status"`
	ExternalID    string `json:"external_id"`
}

const (
	intervalMonth = "month"
	intervalYear  = "year"
)

// Interval returns the billing interval ("month", "year") and count.
func (p *Product) Interval() (interval string, count int) {
	switch p.BillingPeriod {
	case "every-month":
		return intervalMonth, 1
	case "every-three-months":
		return intervalMonth, 3
	case "every-six-months":
		return intervalMonth, 6
	case "every-year":
		return intervalYear, 1
	}
	return "", 0
}

// Customer is a Creem customer.
type Customer struct {
	ID    string `json:"id"`
	Email string `json:"email"`
	Name  string `json:"name"`
}

// productRef is a product field that is either an ID or an expanded object.
type productRef struct {
	ID      string
	Product *Product
}

func (r *productRef) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && b[0] == '"' {
		return json.Unmarshal(b, &r.ID)
	}
	if bytes.Equal(b, []byte("null")) {
		return nil
	}
	var p Product
	if err := json.Unmarshal(b, &p); err != nil {
		return err
	}
	r.Product, r.ID = &p, p.ID
	return nil
}

// customerRef is a customer field that is either an ID or an expanded object.
type customerRef struct {
	ID       string
	Customer *Customer
}

func (r *customerRef) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && b[0] == '"' {
		return json.Unmarshal(b, &r.ID)
	}
	if bytes.Equal(b, []byte("null")) {
		return nil
	}
	var c Customer
	if err := json.Unmarshal(b, &c); err != nil {
		return err
	}
	r.Customer, r.ID = &c, c.ID
	return nil
}

// Subscription is a Creem subscription, as returned by the API and carried
// in subscription.* webhooks.
type Subscription struct {
	ID                     string                 `json:"id"`
	Status                 string                 `json:"status"`
	Product                productRef             `json:"product"`
	Customer               customerRef            `json:"customer"`
	NextTransactionDate    *time.Time             `json:"next_transaction_date"`
	CurrentPeriodStartDate *time.Time             `json:"current_period_start_date"`
	CurrentPeriodEndDate   *time.Time             `json:"current_period_end_date"`
	CanceledAt             *time.Time             `json:"canceled_at"`
	CreatedAt              time.Time              `json:"created_at"`
	Metadata               map[string]interface{} `json:"metadata"`
	// LastTransaction is the latest paid transaction. subscription.paid
	// carries the payment just made; the API carries it too.
	LastTransaction transactionRef `json:"last_transaction"`
}

// transactionRef is an expanded transaction, or nothing. Any other shape
// (an ID, null) is ignored rather than failing the whole subscription.
type transactionRef struct{ *Transaction }

func (r *transactionRef) UnmarshalJSON(b []byte) error {
	if len(b) == 0 || b[0] != '{' {
		return nil
	}
	var t Transaction
	if err := json.Unmarshal(b, &t); err == nil {
		r.Transaction = &t
	}
	return nil
}

// UserID returns metadata.user_id, or "".
func (s *Subscription) UserID() string {
	if v, ok := s.Metadata["user_id"].(string); ok {
		return v
	}
	return ""
}

// State is a subscription mapped onto Budgero's users columns.
type State struct {
	Status           string
	EndsAt           *time.Time
	CurrentPeriodEnd *time.Time
	TrialEndsAt      *time.Time
}

// MapState maps a Creem subscription to Budgero's subscription state.
//
// Creem's scheduled_cancel ("cancellation queued for period end") is
// Budgero's cancelled: still paid up until subscription_ends_at. Creem's
// canceled and expired mean the subscription has ended.
func MapState(s *Subscription) State {
	periodEnd := s.CurrentPeriodEndDate
	switch s.Status {
	case statusActive:
		renews := s.NextTransactionDate
		if renews == nil {
			renews = periodEnd
		}
		return State{Status: domain.SubscriptionActive, EndsAt: renews, CurrentPeriodEnd: periodEnd}
	case statusScheduledCancel:
		return State{Status: domain.SubscriptionCancelled, EndsAt: periodEnd, CurrentPeriodEnd: periodEnd}
	case statusTrialing:
		return State{Status: domain.SubscriptionTrialing, EndsAt: s.NextTransactionDate, CurrentPeriodEnd: periodEnd, TrialEndsAt: periodEnd}
	case statusPastDue, statusUnpaid:
		return State{Status: domain.SubscriptionPastDue, CurrentPeriodEnd: periodEnd}
	case statusPaused:
		return State{Status: domain.SubscriptionPaused}
	case statusCanceled, statusExpired:
		ends := s.CanceledAt
		if ends == nil {
			ends = periodEnd
		}
		return State{Status: domain.SubscriptionExpired, EndsAt: ends}
	default:
		return State{Status: domain.SubscriptionInactive}
	}
}

// millis is a timestamp Creem sends either as epoch milliseconds or as an
// RFC 3339 string.
type millis struct{ time.Time }

func (m *millis) UnmarshalJSON(b []byte) error {
	if bytes.Equal(b, []byte("null")) {
		return nil
	}
	if len(b) > 0 && b[0] == '"' {
		var s string
		if err := json.Unmarshal(b, &s); err != nil {
			return err
		}
		t, err := time.Parse(time.RFC3339Nano, s)
		if err != nil {
			return err
		}
		m.Time = t
		return nil
	}
	n, err := strconv.ParseFloat(string(b), 64)
	if err != nil {
		return err
	}
	m.Time = time.UnixMilli(int64(n)).UTC()
	return nil
}

// Transaction is a Creem payment.
type Transaction struct {
	ID             string `json:"id"`
	Amount         int    `json:"amount"`
	AmountPaid     int    `json:"amount_paid"`
	DiscountAmount int    `json:"discount_amount"`
	Currency       string `json:"currency"`
	Type           string `json:"type"`
	TaxAmount      int    `json:"tax_amount"`
	Status         string `json:"status"`
	RefundedAmount int    `json:"refunded_amount"`
	Subscription   string `json:"subscription"`
	Customer       string `json:"customer"`
	Description    string `json:"description"`
	CreatedAt      millis `json:"created_at"`
	Mode           string `json:"mode"`
}

// Net returns what the transaction earned without tax, in minor units
// (amount_paid includes the tax and is after discounts).
func (t *Transaction) Net() int { return t.AmountPaid - t.TaxAmount }

// Event is a webhook delivery envelope.
type Event struct {
	ID        string          `json:"id"`
	EventType string          `json:"eventType"`
	Object    json.RawMessage `json:"object"`
}

// Checkout is a checkout session (also the object of checkout.completed).
type Checkout struct {
	ID           string                 `json:"id"`
	Status       string                 `json:"status"`
	CheckoutURL  string                 `json:"checkout_url"`
	Metadata     map[string]interface{} `json:"metadata"`
	Subscription json.RawMessage        `json:"subscription"`
	Customer     customerRef            `json:"customer"`
}

// SubscriptionID returns the checkout's subscription ID, expanded or not.
func (c *Checkout) SubscriptionID() string {
	if len(c.Subscription) == 0 || bytes.Equal(c.Subscription, []byte("null")) {
		return ""
	}
	var id string
	if json.Unmarshal(c.Subscription, &id) == nil {
		return id
	}
	var sub struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(c.Subscription, &sub)
	return sub.ID
}

// UserID returns metadata.user_id, or "".
func (c *Checkout) UserID() string {
	if v, ok := c.Metadata["user_id"].(string); ok {
		return v
	}
	return ""
}
