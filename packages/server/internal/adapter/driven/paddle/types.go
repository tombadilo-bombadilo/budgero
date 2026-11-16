package paddle

import (
	"encoding/json"
	"strconv"
	"time"

	"budgero-server/internal/domain"
)

// Paddle subscription statuses.
const (
	statusActive   = "active"
	statusTrialing = "trialing"
	statusPastDue  = "past_due"
	statusPaused   = "paused"
	statusCanceled = "canceled"
)

// BillingCycle is a price's or subscription's billing interval.
type BillingCycle struct {
	Interval  string `json:"interval"`
	Frequency int    `json:"frequency"`
}

// Money is an amount in the lowest currency unit, as a string.
type Money struct {
	Amount       string `json:"amount"`
	CurrencyCode string `json:"currency_code"`
}

// Cents parses Amount; 0 when unparseable.
func (m Money) Cents() int {
	n, _ := strconv.Atoi(m.Amount)
	return n
}

// Price is a Paddle price (the counterpart of a Lemon Squeezy variant).
type Price struct {
	ID           string        `json:"id"`
	ProductID    string        `json:"product_id"`
	Name         string        `json:"name"`
	Description  string        `json:"description"`
	BillingCycle *BillingCycle `json:"billing_cycle"`
	UnitPrice    Money         `json:"unit_price"`
	Status       string        `json:"status"`
	Product      *Product      `json:"product,omitempty"`
}

// Product is a Paddle product.
type Product struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Status      string `json:"status"`
}

// TimePeriod is a billing period.
type TimePeriod struct {
	StartsAt time.Time `json:"starts_at"`
	EndsAt   time.Time `json:"ends_at"`
}

// ScheduledChange is a change that takes effect at the next billing date.
type ScheduledChange struct {
	Action      string     `json:"action"` // cancel | pause | resume
	EffectiveAt time.Time  `json:"effective_at"`
	ResumeAt    *time.Time `json:"resume_at"`
}

// SubscriptionItem is one line of a subscription.
type SubscriptionItem struct {
	Status   string   `json:"status"`
	Quantity int      `json:"quantity"`
	Price    Price    `json:"price"`
	Product  *Product `json:"product,omitempty"`
}

// CustomData is the custom_data Budgero attaches to checkouts.
type CustomData struct {
	UserID string `json:"user_id"`
}

// Subscription is a Paddle subscription entity, as returned by the API and
// carried in subscription.* webhooks.
type Subscription struct {
	ID                   string             `json:"id"`
	Status               string             `json:"status"`
	CustomerID           string             `json:"customer_id"`
	CurrencyCode         string             `json:"currency_code"`
	CreatedAt            time.Time          `json:"created_at"`
	UpdatedAt            time.Time          `json:"updated_at"`
	StartedAt            *time.Time         `json:"started_at"`
	NextBilledAt         *time.Time         `json:"next_billed_at"`
	PausedAt             *time.Time         `json:"paused_at"`
	CanceledAt           *time.Time         `json:"canceled_at"`
	CurrentBillingPeriod *TimePeriod        `json:"current_billing_period"`
	BillingCycle         BillingCycle       `json:"billing_cycle"`
	ScheduledChange      *ScheduledChange   `json:"scheduled_change"`
	Items                []SubscriptionItem `json:"items"`
	CustomData           *CustomData        `json:"custom_data"`
	ManagementURLs       *struct {
		UpdatePaymentMethod string `json:"update_payment_method"`
		Cancel              string `json:"cancel"`
	} `json:"management_urls"`
}

// PriceID returns the first item's price ID.
func (s *Subscription) PriceID() string {
	if len(s.Items) == 0 {
		return ""
	}
	return s.Items[0].Price.ID
}

// UserID returns custom_data.user_id, or "".
func (s *Subscription) UserID() string {
	if s.CustomData == nil {
		return ""
	}
	return s.CustomData.UserID
}

// periodEnd returns the end of the current billing period.
func (s *Subscription) periodEnd() *time.Time {
	if s.CurrentBillingPeriod == nil || s.CurrentBillingPeriod.EndsAt.IsZero() {
		return nil
	}
	t := s.CurrentBillingPeriod.EndsAt
	return &t
}

// State is a subscription mapped onto Budgero's users columns.
type State struct {
	// Status is a domain.Subscription* status.
	Status string
	// EndsAt is subscription_ends_at: the renewal date while active (same as
	// the Lemon Squeezy integration), the access end once cancelled.
	EndsAt *time.Time
	// CurrentPeriodEnd is the end of the paid (or dunning) period.
	CurrentPeriodEnd *time.Time
	// TrialEndsAt is set for Paddle-side trials only (Budgero trials are app-side).
	TrialEndsAt *time.Time
}

// MapState maps a Paddle subscription to Budgero's subscription state.
//
// Paddle keeps a subscription "active" with a scheduled cancel until the period
// ends, then marks it "canceled". Budgero's "cancelled" means "cancelled but
// still paid up" (access until subscription_ends_at), so a scheduled cancel
// maps to cancelled and Paddle's canceled maps to expired.
func MapState(s *Subscription) State {
	periodEnd := s.periodEnd()
	switch s.Status {
	case statusActive:
		if s.ScheduledChange != nil && s.ScheduledChange.Action == "cancel" {
			ends := s.ScheduledChange.EffectiveAt
			return State{Status: domain.SubscriptionCancelled, EndsAt: &ends, CurrentPeriodEnd: periodEnd}
		}
		renews := s.NextBilledAt
		if renews == nil {
			renews = periodEnd
		}
		return State{Status: domain.SubscriptionActive, EndsAt: renews, CurrentPeriodEnd: periodEnd}
	case statusTrialing:
		return State{Status: domain.SubscriptionTrialing, EndsAt: s.NextBilledAt, CurrentPeriodEnd: periodEnd, TrialEndsAt: periodEnd}
	case statusPastDue:
		return State{Status: domain.SubscriptionPastDue, CurrentPeriodEnd: periodEnd}
	case statusPaused:
		return State{Status: domain.SubscriptionPaused}
	case statusCanceled:
		return State{Status: domain.SubscriptionExpired, EndsAt: s.CanceledAt}
	default:
		return State{Status: domain.SubscriptionInactive}
	}
}

// Transaction is a Paddle transaction (checkout, renewal, plan change charge).
type Transaction struct {
	ID             string      `json:"id"`
	Status         string      `json:"status"`
	CustomerID     string      `json:"customer_id"`
	SubscriptionID string      `json:"subscription_id"`
	Origin         string      `json:"origin"`
	InvoiceNumber  string      `json:"invoice_number"`
	CurrencyCode   string      `json:"currency_code"`
	CreatedAt      time.Time   `json:"created_at"`
	UpdatedAt      time.Time   `json:"updated_at"`
	BilledAt       *time.Time  `json:"billed_at"`
	CustomData     *CustomData `json:"custom_data"`
	Details        struct {
		Totals struct {
			Subtotal   string `json:"subtotal"`
			Discount   string `json:"discount"`
			Tax        string `json:"tax"`
			Total      string `json:"total"`
			GrandTotal string `json:"grand_total"`
		} `json:"totals"`
	} `json:"details"`
	Payments []struct {
		Status        string `json:"status"`
		MethodDetails *struct {
			Type string `json:"type"`
			Card *struct {
				Type  string `json:"type"`
				Last4 string `json:"last4"`
			} `json:"card"`
		} `json:"method_details"`
	} `json:"payments"`
	Items []struct {
		Price Price `json:"price"`
	} `json:"items"`
	Checkout *struct {
		URL string `json:"url"`
	} `json:"checkout"`
}

// Customer is a Paddle customer.
type Customer struct {
	ID    string `json:"id"`
	Email string `json:"email"`
	Name  string `json:"name"`
}

// Event is a webhook notification envelope.
type Event struct {
	EventID    string          `json:"event_id"`
	EventType  string          `json:"event_type"`
	OccurredAt time.Time       `json:"occurred_at"`
	Data       json.RawMessage `json:"data"`
}
