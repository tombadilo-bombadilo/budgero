package paddle

import (
	"context"
	"fmt"
	"strings"
	"sync"

	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/external"

	"github.com/rs/zerolog/log"
)

// PaymentProvider implements external.PaymentProvider with Paddle Billing.
// Paddle prices play the role of Lemon Squeezy variants: a "variant ID" here
// is a price ID (pri_…).
type PaymentProvider struct {
	client *Client
}

// NewPaymentProvider creates a Paddle PaymentProvider.
func NewPaymentProvider(client *Client) *PaymentProvider {
	return &PaymentProvider{client: client}
}

var _ external.SubscriptionManager = (*PaymentProvider)(nil)

// Client returns the underlying API client.
func (p *PaymentProvider) Client() *Client { return p.client }

// Name returns domain.PaymentProviderPaddle.
func (p *PaymentProvider) Name() string { return domain.PaymentProviderPaddle }

// CreateCheckout creates the transaction the app's Paddle.js overlay opens.
func (p *PaymentProvider) CreateCheckout(userID, userEmail, variantID string) (*external.Checkout, error) {
	txn, err := p.client.CreateCheckoutTransaction(context.Background(), userID, userEmail, variantID)
	if err != nil {
		return nil, err
	}
	co := &external.Checkout{TransactionID: txn.ID}
	if txn.Checkout != nil {
		co.URL = txn.Checkout.URL
	}
	return co, nil
}

// VerifyWebhookSignature checks a Paddle-Signature header.
func (p *PaymentProvider) VerifyWebhookSignature(payload []byte, signature string) bool {
	return p.client.VerifyWebhookSignature(payload, signature)
}

// GetSubscription returns subscription details with invoices.
func (p *PaymentProvider) GetSubscription(subscriptionID string) (*external.SubscriptionDetails, error) {
	sub, err := p.client.GetSubscription(context.Background(), subscriptionID)
	if err != nil {
		return nil, err
	}
	state := MapState(sub)
	d := &external.SubscriptionDetails{
		ID:               sub.ID,
		Status:           state.Status,
		CustomerID:       sub.CustomerID,
		VariantID:        sub.PriceID(),
		CurrentPeriodEnd: state.CurrentPeriodEnd,
		TrialEndsAt:      state.TrialEndsAt,
	}
	if state.Status == domain.SubscriptionCancelled || state.Status == domain.SubscriptionExpired {
		d.EndsAt = state.EndsAt
	} else {
		d.RenewsAt = sub.NextBilledAt
	}
	if len(sub.Items) > 0 {
		price := sub.Items[0].Price
		d.VariantName = priceName(&price)
		d.PriceCents = price.UnitPrice.Cents()
		d.PriceFormatted = formatMoney(d.PriceCents, price.UnitPrice.CurrencyCode)
		if price.BillingCycle != nil {
			d.Interval = price.BillingCycle.Interval
			d.IntervalCount = price.BillingCycle.Frequency
		}
		if sub.Items[0].Product != nil {
			d.ProductName = sub.Items[0].Product.Name
		}
	}
	if sub.ManagementURLs != nil {
		d.UpdatePaymentURL = sub.ManagementURLs.UpdatePaymentMethod
	}

	if invoices, err := p.GetSubscriptionInvoices(subscriptionID); err == nil {
		for i := range invoices {
			inv := &invoices[i]
			if inv.Status == invoicePaid && d.LatestInvoice == nil {
				d.LatestInvoice = inv
			}
			if d.CardBrand == nil && inv.CardBrand != "" {
				brand, last4 := inv.CardBrand, inv.CardLastFour
				d.CardBrand, d.CardLastFour = &brand, &last4
			}
		}
	} else {
		log.Warn().Err(err).Str("subscription_id", subscriptionID).Msg("Paddle: failed to load transactions")
	}
	return d, nil
}

// CancelSubscription schedules a cancel at the end of the billing period.
func (p *PaymentProvider) CancelSubscription(subscriptionID string) error {
	_, err := p.client.CancelSubscription(context.Background(), subscriptionID)
	return err
}

// ResumeSubscription removes a scheduled cancel.
func (p *PaymentProvider) ResumeSubscription(subscriptionID string) error {
	_, err := p.client.ResumeSubscription(context.Background(), subscriptionID)
	return err
}

// UpdateSubscriptionPlan switches to another price, prorated immediately.
func (p *PaymentProvider) UpdateSubscriptionPlan(subscriptionID, variantID string) error {
	_, err := p.client.UpdateSubscriptionPlan(context.Background(), subscriptionID, variantID)
	return err
}

// invoicePaid is the Lemon Squeezy invoice status for a paid invoice.
const invoicePaid = "paid"

// maxInvoiceLinks caps the invoice PDF links fetched per listing (one API call each).
const maxInvoiceLinks = 24

// GetSubscriptionInvoices returns billed transactions as invoices, newest first.
func (p *PaymentProvider) GetSubscriptionInvoices(subscriptionID string) ([]external.Invoice, error) {
	txns, err := p.client.ListSubscriptionTransactions(context.Background(), subscriptionID)
	if err != nil {
		return nil, err
	}
	invoices := make([]external.Invoice, 0, len(txns))
	for i := range txns {
		if inv, ok := transactionToInvoice(&txns[i], p.client.IsSandbox()); ok {
			invoices = append(invoices, inv)
		}
	}

	// Invoice PDF links expire, so fetch them per listing, in parallel.
	var wg sync.WaitGroup
	for i := range invoices {
		if i >= maxInvoiceLinks || invoices[i].Status != invoicePaid {
			continue
		}
		wg.Add(1)
		go func(inv *external.Invoice) {
			defer wg.Done()
			if u, err := p.client.GetInvoiceURL(context.Background(), inv.ID); err == nil {
				inv.InvoiceURL = u
			}
		}(&invoices[i])
	}
	wg.Wait()
	return invoices, nil
}

// GetCustomerPortalURL returns a customer portal link.
func (p *PaymentProvider) GetCustomerPortalURL(customerID string) (string, error) {
	return p.client.CreatePortalURL(context.Background(), customerID, "")
}

// GetCustomerPortalURLFromSubscription returns a customer portal link for the
// subscription's customer.
func (p *PaymentProvider) GetCustomerPortalURLFromSubscription(subscriptionID string) (string, error) {
	sub, err := p.client.GetSubscription(context.Background(), subscriptionID)
	if err != nil {
		return "", err
	}
	return p.client.CreatePortalURL(context.Background(), sub.CustomerID, sub.ID)
}

// GetProducts returns the products of active prices.
func (p *PaymentProvider) GetProducts() ([]external.Product, error) {
	prices, err := p.client.ListPrices(context.Background())
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	out := make([]external.Product, 0, len(prices))
	for i := range prices {
		pr := prices[i].Product
		if pr == nil || seen[pr.ID] {
			continue
		}
		seen[pr.ID] = true
		out = append(out, external.Product{ID: pr.ID, Name: pr.Name, Description: pr.Description})
	}
	return out, nil
}

// GetVariants returns active prices as variants, cheapest first. productID
// filters by product when non-empty.
func (p *PaymentProvider) GetVariants(productID string) ([]external.Variant, error) {
	prices, err := p.client.ListPrices(context.Background())
	if err != nil {
		return nil, err
	}
	sortPrices(prices)
	out := make([]external.Variant, 0, len(prices))
	for i := range prices {
		if productID != "" && prices[i].ProductID != productID {
			continue
		}
		v := priceToVariant(&prices[i])
		v.Sort = len(out)
		out = append(out, v)
	}
	return out, nil
}

// GetVariantByID returns one price as a variant.
func (p *PaymentProvider) GetVariantByID(variantID string) (*external.Variant, error) {
	price, err := p.client.GetPrice(context.Background(), variantID)
	if err != nil {
		return nil, err
	}
	v := priceToVariant(price)
	return &v, nil
}

func priceName(p *Price) string {
	if p.Name != "" {
		return p.Name
	}
	return p.Description
}

func priceToVariant(p *Price) external.Variant {
	v := external.Variant{
		ID:             p.ID,
		Name:           priceName(p),
		Description:    p.Description,
		Price:          p.UnitPrice.Cents(),
		PriceFormatted: formatMoney(p.UnitPrice.Cents(), p.UnitPrice.CurrencyCode),
		IsSubscription: p.BillingCycle != nil,
	}
	if p.BillingCycle != nil {
		v.Interval = p.BillingCycle.Interval
		v.IntervalCount = p.BillingCycle.Frequency
	}
	return v
}

// transactionToInvoice maps a transaction onto the Lemon Squeezy-shaped
// invoice the app renders. Drafts and unbilled checkouts are skipped.
func transactionToInvoice(t *Transaction, testMode bool) (external.Invoice, bool) {
	var status string
	switch t.Status {
	case "completed", "paid":
		status = invoicePaid
	case "billed", "past_due":
		status = "pending"
	case "canceled":
		status = "void"
	default: // draft, ready: an abandoned or open checkout
		return external.Invoice{}, false
	}
	totals := t.Details.Totals
	cents := func(s string) int { return Money{Amount: s}.Cents() }
	inv := external.Invoice{
		ID:              t.ID,
		BillingReason:   billingReason(t.Origin),
		Status:          status,
		StatusFormatted: strings.ToUpper(status[:1]) + status[1:],
		Currency:        t.CurrencyCode,
		Subtotal:        cents(totals.Subtotal),
		DiscountTotal:   cents(totals.Discount),
		Tax:             cents(totals.Tax),
		Total:           cents(totals.GrandTotal),
		CreatedAt:       t.CreatedAt,
		UpdatedAt:       t.UpdatedAt,
		TestMode:        testMode,
	}
	if t.BilledAt != nil {
		inv.CreatedAt = *t.BilledAt
	}
	if inv.Total == 0 {
		inv.Total = cents(totals.Total)
	}
	inv.SubtotalFormatted = formatMoney(inv.Subtotal, t.CurrencyCode)
	inv.DiscountTotalFormatted = formatMoney(inv.DiscountTotal, t.CurrencyCode)
	inv.TaxFormatted = formatMoney(inv.Tax, t.CurrencyCode)
	inv.TotalFormatted = formatMoney(inv.Total, t.CurrencyCode)
	for _, pay := range t.Payments {
		if pay.MethodDetails == nil {
			continue
		}
		if pay.MethodDetails.Card != nil {
			inv.CardBrand = pay.MethodDetails.Card.Type
			inv.CardLastFour = pay.MethodDetails.Card.Last4
		} else {
			inv.CardBrand = pay.MethodDetails.Type
		}
		break
	}
	return inv, true
}

// billingReason maps a transaction origin to Lemon Squeezy's billing_reason.
func billingReason(origin string) string {
	switch origin {
	case "subscription_recurring":
		return "renewal"
	case "subscription_update", "subscription_charge", "subscription_payment_method_change":
		return "updated"
	default:
		return "initial"
	}
}

func formatMoney(cents int, currency string) string {
	symbol := map[string]string{"USD": "$", "EUR": "€", "GBP": "£"}[strings.ToUpper(currency)]
	if symbol == "" && currency != "" {
		symbol = strings.ToUpper(currency) + " "
	}
	if symbol == "" {
		symbol = "$"
	}
	sign := ""
	if cents < 0 {
		sign, cents = "-", -cents
	}
	return fmt.Sprintf("%s%s%d.%02d", sign, symbol, cents/100, cents%100)
}

// IsSandbox reports whether this is the sandbox environment.
func (p *PaymentProvider) IsSandbox() bool { return p.client.IsSandbox() }

// Snapshot returns the subscription's current state.
func (p *PaymentProvider) Snapshot(ctx context.Context, subscriptionID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.GetSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// ScheduleCancel cancels at the end of the billing period.
func (p *PaymentProvider) ScheduleCancel(ctx context.Context, subscriptionID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.CancelSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// Resume removes a scheduled cancel.
func (p *PaymentProvider) Resume(ctx context.Context, subscriptionID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.ResumeSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// ChangePlan switches to another price, prorated immediately.
func (p *PaymentProvider) ChangePlan(ctx context.Context, subscriptionID, variantID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.UpdateSubscriptionPlan(ctx, subscriptionID, variantID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// PortalURL creates a customer portal session. Without a customer ID it is
// looked up from the subscription.
func (p *PaymentProvider) PortalURL(ctx context.Context, customerID, subscriptionID string) (string, error) {
	if customerID == "" && subscriptionID != "" {
		sub, err := p.client.GetSubscription(ctx, subscriptionID)
		if err != nil {
			return "", err
		}
		customerID = sub.CustomerID
	}
	if customerID == "" {
		return "", fmt.Errorf("paddle: no customer for portal")
	}
	return p.client.CreatePortalURL(ctx, customerID, subscriptionID)
}

// SnapshotOf maps a Paddle subscription onto Budgero's columns.
func SnapshotOf(sub *Subscription) *external.SubscriptionSnapshot {
	st := MapState(sub)
	return &external.SubscriptionSnapshot{
		ID:               sub.ID,
		CustomerID:       sub.CustomerID,
		VariantID:        sub.PriceID(),
		UserID:           sub.UserID(),
		Interval:         sub.BillingCycle.Interval,
		Status:           st.Status,
		EndsAt:           st.EndsAt,
		CurrentPeriodEnd: st.CurrentPeriodEnd,
		TrialEndsAt:      st.TrialEndsAt,
	}
}
