package creem

import (
	"context"
	"errors"
	"strings"

	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/external"
)

// PaymentProvider implements external.SubscriptionManager with Creem. Each
// plan is a Creem product, so a "variant ID" here is a product ID (prod_…).
type PaymentProvider struct {
	client     *Client
	successURL string
}

// NewPaymentProvider creates a Creem PaymentProvider. appURL is the app's
// base URL; checkouts return to <appURL>/subscription/success.
func NewPaymentProvider(client *Client, appURL string) *PaymentProvider {
	success := ""
	if appURL != "" {
		success = strings.TrimRight(appURL, "/") + "/subscription/success"
	}
	return &PaymentProvider{client: client, successURL: success}
}

var _ external.SubscriptionManager = (*PaymentProvider)(nil)

// Client returns the underlying API client.
func (p *PaymentProvider) Client() *Client { return p.client }

// Name returns domain.PaymentProviderCreem.
func (p *PaymentProvider) Name() string { return domain.PaymentProviderCreem }

// IsSandbox reports test mode.
func (p *PaymentProvider) IsSandbox() bool { return p.client.IsTest() }

// CreateCheckout starts a hosted checkout and returns its URL.
func (p *PaymentProvider) CreateCheckout(userID, userEmail, variantID string) (*external.Checkout, error) {
	// No success URL: the app's overlay handles completion in-place (a
	// success URL makes Creem's embed reload the page there).
	co, err := p.client.CreateCheckout(context.Background(), userID, userEmail, variantID, "")
	if err != nil {
		return nil, err
	}
	if co.CheckoutURL == "" {
		return nil, errors.New("creem: checkout has no URL")
	}
	return &external.Checkout{URL: co.CheckoutURL}, nil
}

// VerifyWebhookSignature checks a creem-signature header.
func (p *PaymentProvider) VerifyWebhookSignature(payload []byte, signature string) bool {
	return p.client.VerifyWebhookSignature(payload, signature)
}

// GetSubscription returns subscription details with invoices.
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
		CustomerID:       sub.Customer.ID,
		VariantID:        sub.Product.ID,
		CurrentPeriodEnd: state.CurrentPeriodEnd,
		TrialEndsAt:      state.TrialEndsAt,
	}
	if state.Status == domain.SubscriptionCancelled || state.Status == domain.SubscriptionExpired {
		d.EndsAt = state.EndsAt
	} else {
		d.RenewsAt = sub.NextTransactionDate
	}
	product := sub.Product.Product
	if product == nil && sub.Product.ID != "" {
		product, _ = p.client.GetProduct(ctx, sub.Product.ID)
	}
	if product != nil {
		d.VariantName = planName(product)
		d.ProductName = "Budgero Cloud"
		d.PriceCents = product.Price
		d.PriceFormatted = formatMoney(product.Price, product.Currency)
		d.Interval, d.IntervalCount = product.Interval()
	}
	if invoices, err := p.invoices(ctx, sub); err == nil {
		for i := range invoices {
			if invoices[i].Status == invoicePaid {
				d.LatestInvoice = &invoices[i]
				break
			}
		}
	}
	return d, nil
}

// CancelSubscription schedules a cancel at period end.
func (p *PaymentProvider) CancelSubscription(subscriptionID string) error {
	_, err := p.client.CancelSubscription(context.Background(), subscriptionID)
	return err
}

// ResumeSubscription undoes a scheduled cancel.
func (p *PaymentProvider) ResumeSubscription(subscriptionID string) error {
	_, err := p.client.ResumeSubscription(context.Background(), subscriptionID)
	return err
}

// UpdateSubscriptionPlan switches product, prorated immediately.
func (p *PaymentProvider) UpdateSubscriptionPlan(subscriptionID, variantID string) error {
	_, err := p.client.UpgradeSubscription(context.Background(), subscriptionID, variantID)
	return err
}

// Lemon Squeezy-style invoice statuses.
const (
	invoicePaid     = "paid"
	invoiceRefunded = "refunded"
)

// GetSubscriptionInvoices returns the subscription's payments as invoices.
func (p *PaymentProvider) GetSubscriptionInvoices(subscriptionID string) ([]external.Invoice, error) {
	ctx := context.Background()
	sub, err := p.client.GetSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	return p.invoices(ctx, sub)
}

func (p *PaymentProvider) invoices(ctx context.Context, sub *Subscription) ([]external.Invoice, error) {
	if sub.Customer.ID == "" {
		return nil, nil
	}
	txns, err := p.client.ListCustomerTransactions(ctx, sub.Customer.ID)
	if err != nil {
		return nil, err
	}
	out := make([]external.Invoice, 0, len(txns))
	for i := range txns {
		t := &txns[i]
		if t.Subscription != "" && t.Subscription != sub.ID {
			continue
		}
		out = append(out, transactionToInvoice(t))
	}
	return out, nil
}

// transactionToInvoice maps a Creem transaction onto the invoice shape the
// app renders. Creem has no per-invoice PDF link; invoices are in the
// customer portal.
func transactionToInvoice(t *Transaction) external.Invoice {
	status := invoicePaid
	switch {
	case t.RefundedAmount > 0 && t.RefundedAmount >= t.AmountPaid:
		status = invoiceRefunded
	case t.Status == "pending":
		status = "pending"
	case t.Status == "failed" || t.Status == "void":
		status = "void"
	}
	total := t.AmountPaid
	if total == 0 {
		total = t.Amount
	}
	inv := external.Invoice{
		ID:                     t.ID,
		BillingReason:          billingReason(t),
		Status:                 status,
		StatusFormatted:        strings.ToUpper(status[:1]) + status[1:],
		Currency:               t.Currency,
		Subtotal:               total - t.TaxAmount,
		DiscountTotal:          t.DiscountAmount,
		Tax:                    t.TaxAmount,
		Total:                  total,
		CreatedAt:              t.CreatedAt.Time,
		UpdatedAt:              t.CreatedAt.Time,
		Refunded:               status == invoiceRefunded,
		TestMode:               t.Mode == "test",
		SubtotalFormatted:      formatMoney(total-t.TaxAmount, t.Currency),
		DiscountTotalFormatted: formatMoney(t.DiscountAmount, t.Currency),
		TaxFormatted:           formatMoney(t.TaxAmount, t.Currency),
		TotalFormatted:         formatMoney(total, t.Currency),
	}
	return inv
}

func billingReason(t *Transaction) string {
	d := strings.ToLower(t.Description)
	switch {
	case strings.Contains(d, "upgrade") || strings.Contains(d, "prorat") || strings.Contains(d, "update"):
		return "updated"
	case strings.Contains(d, "renew") || strings.Contains(d, "recurring"):
		return "renewal"
	}
	return "initial"
}

// GetCustomerPortalURL returns the customer's billing portal link.
func (p *PaymentProvider) GetCustomerPortalURL(customerID string) (string, error) {
	return p.client.PortalURL(context.Background(), customerID)
}

// GetCustomerPortalURLFromSubscription returns the portal link of the
// subscription's customer.
func (p *PaymentProvider) GetCustomerPortalURLFromSubscription(subscriptionID string) (string, error) {
	return p.PortalURL(context.Background(), "", subscriptionID)
}

// GetProducts returns active products.
func (p *PaymentProvider) GetProducts() ([]external.Product, error) {
	products, err := p.client.ListProducts(context.Background())
	if err != nil {
		return nil, err
	}
	out := make([]external.Product, 0, len(products))
	for i := range products {
		out = append(out, external.Product{ID: products[i].ID, Name: products[i].Name, Description: products[i].Description, Price: products[i].Price})
	}
	return out, nil
}

// GetVariants returns active recurring products as plans, cheapest first.
func (p *PaymentProvider) GetVariants(_ string) ([]external.Variant, error) {
	products, err := p.client.ListProducts(context.Background())
	if err != nil {
		return nil, err
	}
	sortByPrice(products)
	out := make([]external.Variant, 0, len(products))
	for i := range products {
		v := productToVariant(&products[i])
		v.Sort = len(out)
		out = append(out, v)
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

// ScheduleCancel cancels at the end of the period.
func (p *PaymentProvider) ScheduleCancel(ctx context.Context, subscriptionID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.CancelSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// Resume undoes a scheduled cancel.
func (p *PaymentProvider) Resume(ctx context.Context, subscriptionID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.ResumeSubscription(ctx, subscriptionID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// ChangePlan switches product, prorated immediately.
func (p *PaymentProvider) ChangePlan(ctx context.Context, subscriptionID, variantID string) (*external.SubscriptionSnapshot, error) {
	sub, err := p.client.UpgradeSubscription(ctx, subscriptionID, variantID)
	if err != nil {
		return nil, err
	}
	return SnapshotOf(sub), nil
}

// PortalURL returns the customer portal link; without a customer ID it is
// looked up from the subscription.
func (p *PaymentProvider) PortalURL(ctx context.Context, customerID, subscriptionID string) (string, error) {
	if customerID == "" && subscriptionID != "" {
		sub, err := p.client.GetSubscription(ctx, subscriptionID)
		if err != nil {
			return "", err
		}
		customerID = sub.Customer.ID
	}
	if customerID == "" {
		return "", errors.New("creem: no customer for portal")
	}
	return p.client.PortalURL(ctx, customerID)
}

// SnapshotOf maps a Creem subscription onto Budgero's columns.
func SnapshotOf(sub *Subscription) *external.SubscriptionSnapshot {
	st := MapState(sub)
	interval := ""
	if sub.Product.Product != nil {
		interval, _ = sub.Product.Product.Interval()
	}
	snap := &external.SubscriptionSnapshot{
		ID:               sub.ID,
		CustomerID:       sub.Customer.ID,
		VariantID:        sub.Product.ID,
		UserID:           sub.UserID(),
		Interval:         interval,
		Status:           st.Status,
		EndsAt:           st.EndsAt,
		CurrentPeriodEnd: st.CurrentPeriodEnd,
		TrialEndsAt:      st.TrialEndsAt,
	}
	if t := sub.LastTransaction.Transaction; t != nil && t.Currency != "" {
		snap.LastPayment = &external.PaymentAmount{NetCents: t.Net(), Currency: t.Currency}
	}
	return snap
}

// planName is the plan label: "Monthly"/"Yearly" from the billing period.
func planName(p *Product) string {
	switch iv, n := p.Interval(); {
	case iv == intervalYear && n == 1:
		return "Yearly"
	case iv == intervalMonth && n == 1:
		return "Monthly"
	}
	return p.Name
}

func productToVariant(p *Product) external.Variant {
	iv, n := p.Interval()
	return external.Variant{
		ID:             p.ID,
		Name:           planName(p),
		Description:    p.Description,
		Price:          p.Price,
		PriceFormatted: formatMoney(p.Price, p.Currency),
		Interval:       iv,
		IntervalCount:  n,
		IsSubscription: p.BillingType == "recurring",
	}
}

func sortByPrice(products []Product) {
	for i := 1; i < len(products); i++ {
		for j := i; j > 0 && products[j].Price < products[j-1].Price; j-- {
			products[j], products[j-1] = products[j-1], products[j]
		}
	}
}
