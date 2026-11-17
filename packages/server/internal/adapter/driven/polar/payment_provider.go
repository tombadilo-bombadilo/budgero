package polar

import (
	"context"
	"errors"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/external"
)

// PaymentProvider implements external.SubscriptionManager with Polar. Each
// plan is a Polar product, so a "variant ID" here is a product ID.
type PaymentProvider struct {
	client      *Client
	successURL  string
	embedOrigin string
	// offered lists the plans a checkout offers next to the chosen one, so
	// the customer can switch between monthly and yearly on the checkout.
	offered []string
}

// OfferPlans sets the plans every checkout lists (the chosen one first).
func (p *PaymentProvider) OfferPlans(productIDs []string) { p.offered = productIDs }

// NewPaymentProvider creates a Polar PaymentProvider. appURL is the app's
// base URL: checkouts may be embedded on its origin, and a checkout opened
// outside the app returns to <appURL>/subscription/success.
func NewPaymentProvider(client *Client, appURL string) *PaymentProvider {
	p := &PaymentProvider{client: client}
	if appURL != "" {
		p.successURL = strings.TrimRight(appURL, "/") + "/subscription/success"
		if u, err := url.Parse(appURL); err == nil && u.Scheme != "" && u.Host != "" {
			p.embedOrigin = u.Scheme + "://" + u.Host
		}
	}
	return p
}

var _ external.SubscriptionManager = (*PaymentProvider)(nil)

// Client returns the underlying API client.
func (p *PaymentProvider) Client() *Client { return p.client }

// Name returns domain.PaymentProviderPolar.
func (p *PaymentProvider) Name() string { return domain.PaymentProviderPolar }

// IsSandbox reports the sandbox environment.
func (p *PaymentProvider) IsSandbox() bool { return p.client.IsSandbox() }

// CreateCheckout starts a checkout session and returns its URL, which the
// app opens as an embedded overlay (on the app's origin).
func (p *PaymentProvider) CreateCheckout(userID, userEmail, variantID string) (*external.Checkout, error) {
	products := []string{variantID}
	for _, id := range p.offered {
		if id != "" && id != variantID {
			products = append(products, id)
		}
	}
	u, err := p.client.CreateCheckout(context.Background(), userID, userEmail, products, p.successURL, p.embedOrigin)
	if err != nil {
		return nil, err
	}
	if u == "" {
		return nil, errors.New("polar: checkout has no URL")
	}
	return &external.Checkout{URL: u}, nil
}

// VerifyWebhookSignature is not used for Polar: Standard Webhooks needs the
// id and timestamp headers too (see Client.VerifyWebhook).
func (p *PaymentProvider) VerifyWebhookSignature(_ []byte, _ string) bool { return false }

// GetSubscription returns subscription details with the latest invoice.
func (p *PaymentProvider) GetSubscription(subscriptionID string) (*external.SubscriptionDetails, error) {
	ctx := context.Background()
	sub, err := p.client.GetSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	state := MapState(sub)
	d := &external.SubscriptionDetails{
		ID:               sub.ID,
		Status:           state.Status,
		CustomerID:       sub.CustomerID,
		VariantID:        sub.ProductID,
		CurrentPeriodEnd: state.CurrentPeriodEnd,
		TrialEndsAt:      state.TrialEndsAt,
		ProductName:      "Budgero Cloud",
	}
	if state.Status == domain.SubscriptionCancelled || state.Status == domain.SubscriptionExpired {
		d.EndsAt = state.EndsAt
	} else {
		d.RenewsAt = sub.CurrentPeriodEnd
	}
	product := sub.Product
	if product == nil && sub.ProductID != "" {
		product, _ = p.client.GetProduct(ctx, sub.ProductID)
	}
	if product != nil {
		amount, currency := product.FixedPrice()
		d.VariantName = planName(product)
		d.PriceCents = amount
		d.PriceFormatted = formatMoney(amount, currency)
		d.Interval, d.IntervalCount = product.RecurringInterval, product.IntervalCount()
	}
	if sub.CustomerID != "" {
		if brand, last4, err := p.client.DefaultCard(ctx, sub.CustomerID); err == nil && last4 != "" {
			d.CardBrand, d.CardLastFour = &brand, &last4
		}
	}
	if invoices, err := p.GetSubscriptionInvoices(subscriptionID); err == nil {
		for i := range invoices {
			if invoices[i].Status == invoicePaid {
				d.LatestInvoice = &invoices[i]
				break
			}
		}
	}
	return d, nil
}

// CancelSubscription cancels at period end.
func (p *PaymentProvider) CancelSubscription(subscriptionID string) error {
	_, err := p.client.CancelSubscription(context.Background(), subscriptionID)
	return err
}

// ResumeSubscription undoes a cancel at period end.
func (p *PaymentProvider) ResumeSubscription(subscriptionID string) error {
	_, err := p.client.UncancelSubscription(context.Background(), subscriptionID)
	return err
}

// UpdateSubscriptionPlan switches product, prorated now.
func (p *PaymentProvider) UpdateSubscriptionPlan(subscriptionID, variantID string) error {
	_, err := p.client.ChangeProduct(context.Background(), subscriptionID, variantID)
	return err
}

// Lemon Squeezy-style invoice statuses.
const (
	invoicePaid     = "paid"
	invoiceRefunded = "refunded"
)

// GetSubscriptionInvoices returns the subscription's orders as invoices.
// Polar has no stable per-invoice link here; the app opens the customer
// portal for invoices.
func (p *PaymentProvider) GetSubscriptionInvoices(subscriptionID string) ([]external.Invoice, error) {
	orders, err := p.client.ListSubscriptionOrders(context.Background(), subscriptionID)
	if err != nil {
		return nil, err
	}
	sort.SliceStable(orders, func(i, j int) bool { return orders[i].CreatedAt.After(orders[j].CreatedAt) })
	out := make([]external.Invoice, 0, len(orders))
	for i := range orders {
		o := &orders[i]
		var status string
		switch o.Status {
		case "paid", "partially_refunded":
			status = invoicePaid
		case "refunded":
			status = invoiceRefunded
		case "pending":
			status = "pending"
		case "void":
			status = "void"
		default: // draft
			continue
		}
		cur := strings.ToUpper(o.Currency)
		out = append(out, external.Invoice{
			ID:                     o.ID,
			BillingReason:          billingReason(o.BillingReason),
			Status:                 status,
			StatusFormatted:        strings.ToUpper(status[:1]) + status[1:],
			Currency:               cur,
			Subtotal:               o.SubtotalAmount,
			SubtotalFormatted:      formatMoney(o.SubtotalAmount, cur),
			DiscountTotal:          o.DiscountAmount,
			DiscountTotalFormatted: formatMoney(o.DiscountAmount, cur),
			Tax:                    o.TaxAmount,
			TaxFormatted:           formatMoney(o.TaxAmount, cur),
			Total:                  o.TotalAmount,
			TotalFormatted:         formatMoney(o.TotalAmount, cur),
			CreatedAt:              o.CreatedAt,
			UpdatedAt:              o.CreatedAt,
			Refunded:               status == invoiceRefunded,
			TestMode:               p.client.IsSandbox(),
		})
	}
	return out, nil
}

func billingReason(r string) string {
	switch r {
	case "subscription_cycle":
		return "renewal"
	case "subscription_update":
		return "updated"
	}
	return "initial"
}

// GetCustomerPortalURL returns a customer portal link.
func (p *PaymentProvider) GetCustomerPortalURL(customerID string) (string, error) {
	return p.client.PortalURL(context.Background(), customerID)
}

// GetCustomerPortalURLFromSubscription returns the portal link of the
// subscription's customer.
func (p *PaymentProvider) GetCustomerPortalURLFromSubscription(subscriptionID string) (string, error) {
	return p.PortalURL(context.Background(), "", subscriptionID)
}

// GetProducts returns active recurring products.
func (p *PaymentProvider) GetProducts() ([]external.Product, error) {
	products, err := p.client.ListProducts(context.Background())
	if err != nil {
		return nil, err
	}
	out := make([]external.Product, 0, len(products))
	for i := range products {
		amount, _ := products[i].FixedPrice()
		out = append(out, external.Product{ID: products[i].ID, Name: products[i].Name, Description: products[i].Description, Price: amount})
	}
	return out, nil
}

// GetVariants returns active recurring products as plans, cheapest first.
func (p *PaymentProvider) GetVariants(_ string) ([]external.Variant, error) {
	products, err := p.client.ListProducts(context.Background())
	if err != nil {
		return nil, err
	}
	out := make([]external.Variant, 0, len(products))
	for i := range products {
		out = append(out, productToVariant(&products[i]))
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Price < out[j].Price })
	for i := range out {
		out[i].Sort = i
	}
	return out, nil
}

// GetVariantByID returns one product as a plan.
func (p *PaymentProvider) GetVariantByID(variantID string) (*external.Variant, error) {
	product, err := p.client.GetProduct(context.Background(), variantID)
	if err != nil {
		return nil, err
	}
	v := productToVariant(product)
	return &v, nil
}

// Snapshot returns the subscription's current state.
func (p *PaymentProvider) Snapshot(ctx context.Context, subscriptionID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.GetSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// ScheduleCancel cancels at period end.
func (p *PaymentProvider) ScheduleCancel(ctx context.Context, subscriptionID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.CancelSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// Resume undoes a cancel at period end.
func (p *PaymentProvider) Resume(ctx context.Context, subscriptionID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.UncancelSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// ChangePlan switches product, prorated now.
func (p *PaymentProvider) ChangePlan(ctx context.Context, subscriptionID, variantID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.ChangeProduct(ctx, subscriptionID, variantID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// PortalURL returns a customer portal link; without a customer ID it is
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
		return "", errors.New("polar: no customer for portal")
	}
	return p.client.PortalURL(ctx, customerID)
}

// SnapshotOf maps a Polar subscription onto Budgero's columns.
func SnapshotOf(sub *Subscription) *external.SubscriptionSnapshot {
	st := MapState(sub)
	return &external.SubscriptionSnapshot{
		ID:               sub.ID,
		CustomerID:       sub.CustomerID,
		VariantID:        sub.ProductID,
		UserID:           sub.UserID(),
		Interval:         sub.RecurringInterval,
		Status:           st.Status,
		EndsAt:           st.EndsAt,
		CurrentPeriodEnd: st.CurrentPeriodEnd,
		TrialEndsAt:      st.TrialEndsAt,
	}
}

func planName(p *Product) string {
	if p.IntervalCount() == 1 {
		switch p.RecurringInterval {
		case "year":
			return "Yearly"
		case "month":
			return "Monthly"
		}
	}
	return p.Name
}

func productToVariant(p *Product) external.Variant {
	amount, currency := p.FixedPrice()
	return external.Variant{
		ID:             p.ID,
		Name:           planName(p),
		Description:    p.Description,
		Price:          amount,
		PriceFormatted: formatMoney(amount, currency),
		Interval:       p.RecurringInterval,
		IntervalCount:  p.IntervalCount(),
		IsSubscription: p.IsRecurring || p.RecurringInterval != "",
	}
}

func formatMoney(cents int, currency string) string {
	symbol := map[string]string{"USD": "$", "EUR": "€"}[strings.ToUpper(currency)]
	if symbol == "" {
		symbol = strings.ToUpper(currency) + " "
	}
	sign := ""
	if cents < 0 {
		sign, cents = "-", -cents
	}
	frac := strconv.Itoa(cents % 100)
	if len(frac) == 1 {
		frac = "0" + frac
	}
	return sign + symbol + strconv.Itoa(cents/100) + "." + frac
}
