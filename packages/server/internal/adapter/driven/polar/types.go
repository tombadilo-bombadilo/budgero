package polar

import (
	"encoding/json"
	"time"

	"budgero-server/internal/domain"
)

// Polar subscription statuses.
const (
	statusIncomplete        = "incomplete"
	statusIncompleteExpired = "incomplete_expired"
	statusTrialing          = "trialing"
	statusActive            = "active"
	statusPastDue           = "past_due"
	statusCanceled          = "canceled"
	statusUnpaid            = "unpaid"
	statusPaused            = "paused"
)

// Price is one of a product's prices.
type Price struct {
	ID            string `json:"id"`
	AmountType    string `json:"amount_type"`
	PriceAmount   int    `json:"price_amount"`
	PriceCurrency string `json:"price_currency"`
	IsArchived    bool   `json:"is_archived"`
}

// Product is a Polar product; each plan (monthly, yearly) is its own product.
type Product struct {
	ID                     string  `json:"id"`
	Name                   string  `json:"name"`
	Description            string  `json:"description"`
	RecurringInterval      string  `json:"recurring_interval"` // month | year | …
	RecurringIntervalCount int     `json:"recurring_interval_count"`
	IsRecurring            bool    `json:"is_recurring"`
	IsArchived             bool    `json:"is_archived"`
	Prices                 []Price `json:"prices"`
}

// FixedPrice returns the product's active fixed price (amount, currency).
func (p *Product) FixedPrice() (amount int, currency string) {
	for _, pr := range p.Prices {
		if pr.AmountType == "fixed" && !pr.IsArchived {
			return pr.PriceAmount, pr.PriceCurrency
		}
	}
	return 0, "usd"
}

// IntervalCount returns the interval count, defaulting to 1.
func (p *Product) IntervalCount() int {
	if p.RecurringIntervalCount > 0 {
		return p.RecurringIntervalCount
	}
	return 1
}

// Customer is the customer embedded in subscriptions and orders.
type Customer struct {
	ID         string `json:"id"`
	Email      string `json:"email"`
	ExternalID string `json:"external_id"`
}

// Subscription is a Polar subscription, as returned by the API and carried
// in subscription.* webhooks.
type Subscription struct {
	ID                 string                 `json:"id"`
	Status             string                 `json:"status"`
	RecurringInterval  string                 `json:"recurring_interval"`
	CurrentPeriodStart *time.Time             `json:"current_period_start"`
	CurrentPeriodEnd   *time.Time             `json:"current_period_end"`
	TrialEnd           *time.Time             `json:"trial_end"`
	CancelAtPeriodEnd  bool                   `json:"cancel_at_period_end"`
	CanceledAt         *time.Time             `json:"canceled_at"`
	EndsAt             *time.Time             `json:"ends_at"`
	EndedAt            *time.Time             `json:"ended_at"`
	CustomerID         string                 `json:"customer_id"`
	ProductID          string                 `json:"product_id"`
	Metadata           map[string]interface{} `json:"metadata"`
	Customer           *Customer              `json:"customer"`
	Product            *Product               `json:"product"`
}

// UserID returns the Budgero user: metadata.user_id, else the customer's
// external ID (set at checkout).
func (s *Subscription) UserID() string {
	if v, ok := s.Metadata["user_id"].(string); ok && v != "" {
		return v
	}
	if s.Customer != nil {
		return s.Customer.ExternalID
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

// MapState maps a Polar subscription to Budgero's subscription state.
//
// Polar keeps a subscription "active" with cancel_at_period_end until the
// period ends, then marks it "canceled". Budgero's "cancelled" means "still
// paid up until subscription_ends_at", so the former maps to cancelled and
// Polar's canceled to expired.
func MapState(s *Subscription) State {
	periodEnd := s.CurrentPeriodEnd
	switch s.Status {
	case statusActive:
		if s.CancelAtPeriodEnd {
			ends := s.EndsAt
			if ends == nil {
				ends = periodEnd
			}
			return State{Status: domain.SubscriptionCancelled, EndsAt: ends, CurrentPeriodEnd: periodEnd}
		}
		return State{Status: domain.SubscriptionActive, EndsAt: periodEnd, CurrentPeriodEnd: periodEnd}
	case statusTrialing:
		return State{Status: domain.SubscriptionTrialing, EndsAt: periodEnd, CurrentPeriodEnd: periodEnd, TrialEndsAt: s.TrialEnd}
	case statusPastDue, statusUnpaid:
		return State{Status: domain.SubscriptionPastDue, CurrentPeriodEnd: periodEnd}
	case statusPaused:
		return State{Status: domain.SubscriptionPaused}
	case statusCanceled:
		ends := s.EndedAt
		if ends == nil {
			ends = s.EndsAt
		}
		return State{Status: domain.SubscriptionExpired, EndsAt: ends}
	case statusIncomplete, statusIncompleteExpired:
		return State{Status: domain.SubscriptionInactive}
	default:
		return State{Status: domain.SubscriptionInactive}
	}
}

// Order is a Polar order (a payment).
type Order struct {
	ID             string    `json:"id"`
	CreatedAt      time.Time `json:"created_at"`
	Status         string    `json:"status"` // draft | pending | paid | refunded | partially_refunded | void
	SubtotalAmount int       `json:"subtotal_amount"`
	DiscountAmount int       `json:"discount_amount"`
	TaxAmount      int       `json:"tax_amount"`
	TotalAmount    int       `json:"total_amount"`
	RefundedAmount int       `json:"refunded_amount"`
	Currency       string    `json:"currency"`
	BillingReason  string    `json:"billing_reason"`
	SubscriptionID string    `json:"subscription_id"`
}

// Event is a webhook payload.
type Event struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}
