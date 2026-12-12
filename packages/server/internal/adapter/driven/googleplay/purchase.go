package googleplay

import (
	"strconv"
	"strings"
	"time"

	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/external"
)

// Base plans of the subscription product, as set up in Play Console.
const (
	BasePlanMonthly = "monthly"
	BasePlanYearly  = "yearly"
)

// Subscription states of purchases.subscriptionsv2.
const (
	statePending         = "SUBSCRIPTION_STATE_PENDING"
	stateActive          = "SUBSCRIPTION_STATE_ACTIVE"
	statePaused          = "SUBSCRIPTION_STATE_PAUSED"
	stateInGracePeriod   = "SUBSCRIPTION_STATE_IN_GRACE_PERIOD"
	stateOnHold          = "SUBSCRIPTION_STATE_ON_HOLD"
	stateCanceled        = "SUBSCRIPTION_STATE_CANCELED"
	stateExpired         = "SUBSCRIPTION_STATE_EXPIRED"
	statePendingCanceled = "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED"

	ackPending = "ACKNOWLEDGEMENT_STATE_PENDING"
)

type accountIdentifiers struct {
	ObfuscatedExternalAccountID string `json:"obfuscatedExternalAccountId"`
}

type money struct {
	CurrencyCode string `json:"currencyCode"`
	Units        string `json:"units"`
	Nanos        int    `json:"nanos"`
}

type lineItem struct {
	ProductID        string     `json:"productId"`
	ExpiryTime       *time.Time `json:"expiryTime"`
	AutoRenewingPlan *struct {
		AutoRenewEnabled bool   `json:"autoRenewEnabled"`
		RecurringPrice   *money `json:"recurringPrice"`
	} `json:"autoRenewingPlan"`
	OfferDetails struct {
		BasePlanID string `json:"basePlanId"`
	} `json:"offerDetails"`
}

// subscriptionPurchase is the part of SubscriptionPurchaseV2 Budgero reads.
type subscriptionPurchase struct {
	SubscriptionState    string     `json:"subscriptionState"`
	AcknowledgementState string     `json:"acknowledgementState"`
	LinkedPurchaseToken  string     `json:"linkedPurchaseToken"`
	LineItems            []lineItem `json:"lineItems"`
	TestPurchase         *struct{}  `json:"testPurchase"`
	CanceledStateContext struct {
		ReplacementCancellation *struct{} `json:"replacementCancellation"`
	} `json:"canceledStateContext"`
	ExternalAccountIdentifiers accountIdentifiers `json:"externalAccountIdentifiers"`
	// OutOfAppPurchaseContext is set when the user subscribed again from the
	// Play store: the account is on the expired purchase.
	OutOfAppPurchaseContext struct {
		ExpiredExternalAccountIdentifiers accountIdentifiers `json:"expiredExternalAccountIdentifiers"`
	} `json:"outOfAppPurchaseContext"`
}

// Purchase is a Play subscription purchase mapped onto Budgero's columns.
type Purchase struct {
	external.SubscriptionSnapshot
	// Pending means the payment is not completed: no access yet.
	Pending bool
	// NeedsAcknowledge means Google refunds the purchase three days after it
	// was made unless Budgero confirms it.
	NeedsAcknowledge bool
	// LinkedToken is the purchase this one replaced (plan change or resubscribe).
	LinkedToken string

	price *money
}

// item returns the line item of productID that lasts longest (a plan change
// can list the old and the new plan).
func (s *subscriptionPurchase) item(productID string) *lineItem {
	var best *lineItem
	for i := range s.LineItems {
		li := &s.LineItems[i]
		if li.ProductID != productID {
			continue
		}
		if best == nil || (li.ExpiryTime != nil && (best.ExpiryTime == nil || li.ExpiryTime.After(*best.ExpiryTime))) {
			best = li
		}
	}
	return best
}

// purchaseOf maps Google's answer for token; nil when the purchase is for
// another product.
func purchaseOf(token, productID string, s *subscriptionPurchase, now time.Time) *Purchase {
	item := s.item(productID)
	if item == nil {
		return nil
	}
	userID := s.ExternalAccountIdentifiers.ObfuscatedExternalAccountID
	if userID == "" {
		userID = s.OutOfAppPurchaseContext.ExpiredExternalAccountIdentifiers.ObfuscatedExternalAccountID
	}
	p := &Purchase{
		SubscriptionSnapshot: external.SubscriptionSnapshot{
			ID:               token,
			VariantID:        item.OfferDetails.BasePlanID,
			UserID:           userID,
			Interval:         planInterval(item.OfferDetails.BasePlanID),
			Status:           mapStatus(s, item.ExpiryTime, now),
			EndsAt:           item.ExpiryTime,
			CurrentPeriodEnd: item.ExpiryTime,
			Test:             s.TestPurchase != nil,
		},
		Pending:          s.SubscriptionState == statePending,
		NeedsAcknowledge: s.AcknowledgementState == ackPending,
		LinkedToken:      s.LinkedPurchaseToken,
	}
	if item.AutoRenewingPlan != nil {
		p.price = item.AutoRenewingPlan.RecurringPrice
	}
	return p
}

func mapStatus(s *subscriptionPurchase, expiry *time.Time, now time.Time) string {
	switch s.SubscriptionState {
	case stateActive:
		return domain.SubscriptionActive
	case stateInGracePeriod, stateOnHold, statePaused:
		// Payment is overdue (or paused): the expiry date decides whether the
		// user still has access, and Google can still charge later.
		return domain.SubscriptionPastDue
	case stateCanceled:
		if s.CanceledStateContext.ReplacementCancellation != nil || expiry == nil || !expiry.After(now) {
			return domain.SubscriptionExpired
		}
		return domain.SubscriptionCancelled
	case stateExpired, statePendingCanceled:
		return domain.SubscriptionExpired
	}
	return domain.SubscriptionInactive
}

func planInterval(basePlanID string) string {
	switch basePlanID {
	case BasePlanMonthly:
		return "month"
	case BasePlanYearly:
		return "year"
	}
	return ""
}

func planName(basePlanID string) string {
	switch basePlanID {
	case BasePlanMonthly:
		return "Monthly"
	case BasePlanYearly:
		return "Yearly"
	}
	return basePlanID
}

// cents is the price in hundredths of the currency unit.
func (m *money) cents() int {
	if m == nil {
		return 0
	}
	units, _ := strconv.Atoi(m.Units)
	return units*100 + m.Nanos/10_000_000
}

func (m *money) String() string {
	if m == nil {
		return ""
	}
	cents := m.cents()
	fraction := strconv.Itoa(cents % 100)
	if len(fraction) < 2 {
		fraction = "0" + fraction
	}
	amount := strconv.Itoa(cents/100) + "." + fraction
	switch code := strings.ToUpper(m.CurrencyCode); code {
	case "USD":
		return "$" + amount
	case "EUR":
		return "€" + amount
	default:
		return code + " " + amount
	}
}
