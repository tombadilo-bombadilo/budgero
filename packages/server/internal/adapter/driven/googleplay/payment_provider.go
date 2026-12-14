package googleplay

import (
	"context"
	"errors"
	"net/url"
	"time"

	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/external"
)

// PaymentProvider implements external.SubscriptionManager with Google Play.
// A subscription ID is a purchase token and a variant ID is a base plan.
//
// Purchases, plan changes and resuming happen in the Android app or the Play
// store; the server only reads, acknowledges and cancels.
type PaymentProvider struct {
	client *Client
}

// NewPaymentProvider creates a Google Play PaymentProvider.
func NewPaymentProvider(client *Client) *PaymentProvider {
	return &PaymentProvider{client: client}
}

var _ external.SubscriptionManager = (*PaymentProvider)(nil)

var (
	// ErrInAppOnly marks actions that only the Android app or the Play store can do.
	ErrInAppOnly = errors.New("googleplay: only available in the Android app or the Play store")
	// ErrOtherProduct means the purchase is not the Budgero Cloud subscription.
	ErrOtherProduct = errors.New("googleplay: purchase of another product")
	errPending      = errors.New("googleplay: purchase is not paid yet")
)

// Client returns the underlying API client.
func (p *PaymentProvider) Client() *Client { return p.client }

// Name returns domain.PaymentProviderGooglePlay.
func (p *PaymentProvider) Name() string { return domain.PaymentProviderGooglePlay }

// IsSandbox is false: Google marks test purchases one by one (SubscriptionSnapshot.Test).
func (p *PaymentProvider) IsSandbox() bool { return false }

// Purchase returns the current state of a purchase token.
func (p *PaymentProvider) Purchase(ctx context.Context, token string) (*Purchase, error) {
	sub, err := p.client.getSubscription(ctx, token)
	if isGone(err) {
		return &Purchase{SubscriptionSnapshot: external.SubscriptionSnapshot{ID: token, Status: domain.SubscriptionExpired}}, nil
	}
	if err != nil {
		return nil, err
	}
	purchase := purchaseOf(token, p.client.productID, sub, time.Now())
	if purchase == nil {
		return nil, ErrOtherProduct
	}
	return purchase, nil
}

// Acknowledge confirms the purchase to Google, which otherwise refunds it.
func (p *PaymentProvider) Acknowledge(ctx context.Context, token string) error {
	return p.client.acknowledge(ctx, token)
}

// Snapshot returns the subscription's current state.
func (p *PaymentProvider) Snapshot(ctx context.Context, token string) (*external.SubscriptionSnapshot, error) {
	purchase, err := p.Purchase(ctx, token)
	if err != nil {
		return nil, err
	}
	if purchase.Pending {
		return nil, errPending
	}
	return &purchase.SubscriptionSnapshot, nil
}

// ScheduleCancel stops the renewal for the user, who can undo it in the Play store.
func (p *PaymentProvider) ScheduleCancel(ctx context.Context, token string) (*external.SubscriptionSnapshot, error) {
	if err := p.client.cancel(ctx, token, cancelByUser); err != nil {
		return nil, err
	}
	return p.Snapshot(ctx, token)
}

// CancelSubscription stops all future payments for good (deleted accounts).
func (p *PaymentProvider) CancelSubscription(token string) error {
	return p.client.cancel(context.Background(), token, cancelByDeveloper)
}

// GetSubscription returns subscription details. Google sends receipts itself,
// so there are no invoices.
func (p *PaymentProvider) GetSubscription(token string) (*external.SubscriptionDetails, error) {
	purchase, err := p.Purchase(context.Background(), token)
	if err != nil {
		return nil, err
	}
	d := &external.SubscriptionDetails{
		ID:               token,
		Status:           purchase.Status,
		VariantID:        purchase.VariantID,
		VariantName:      planName(purchase.VariantID),
		ProductName:      "Budgero Cloud",
		PriceCents:       purchase.price.cents(),
		PriceFormatted:   purchase.price.String(),
		Interval:         purchase.Interval,
		CurrentPeriodEnd: purchase.CurrentPeriodEnd,
	}
	if purchase.Interval != "" {
		d.IntervalCount = 1
	}
	if purchase.Status == domain.SubscriptionCancelled || purchase.Status == domain.SubscriptionExpired {
		d.EndsAt = purchase.EndsAt
	} else {
		d.RenewsAt = purchase.EndsAt
	}
	return d, nil
}

// PortalURL returns the Play store page that manages the subscription. It
// only works for the Google account that pays.
func (p *PaymentProvider) PortalURL(_ context.Context, _, _ string) (string, error) {
	q := url.Values{"sku": {p.client.productID}, "package": {p.client.packageName}}
	return "https://play.google.com/store/account/subscriptions?" + q.Encode(), nil
}

// GetCustomerPortalURL returns the Play store subscription page.
func (p *PaymentProvider) GetCustomerPortalURL(_ string) (string, error) {
	return p.PortalURL(context.Background(), "", "")
}

// GetCustomerPortalURLFromSubscription returns the Play store subscription page.
func (p *PaymentProvider) GetCustomerPortalURLFromSubscription(_ string) (string, error) {
	return p.PortalURL(context.Background(), "", "")
}

// GetSubscriptionInvoices returns nothing: Google emails the receipts.
func (p *PaymentProvider) GetSubscriptionInvoices(_ string) ([]external.Invoice, error) {
	return nil, nil
}

// GetVariants returns no plans: the app reads them from Play in the user's currency.
func (p *PaymentProvider) GetVariants(_ string) ([]external.Variant, error) {
	return []external.Variant{}, nil
}

// GetProducts returns no products (see GetVariants).
func (p *PaymentProvider) GetProducts() ([]external.Product, error) { return nil, nil }

// GetVariantByID is not supported (see GetVariants).
func (p *PaymentProvider) GetVariantByID(_ string) (*external.Variant, error) {
	return nil, ErrInAppOnly
}

// CreateCheckout is not supported: purchases start in the Android app.
func (p *PaymentProvider) CreateCheckout(_, _, _ string) (*external.Checkout, error) {
	return nil, ErrInAppOnly
}

// VerifyWebhookSignature is always false: Pub/Sub pushes carry a Google ID
// token, checked by the webhook handler.
func (p *PaymentProvider) VerifyWebhookSignature(_ []byte, _ string) bool { return false }

// Resume is not supported: only the user can resume, in the Play store.
func (p *PaymentProvider) Resume(_ context.Context, _ string) (*external.SubscriptionSnapshot, error) {
	return nil, ErrInAppOnly
}

// ResumeSubscription is not supported (see Resume).
func (p *PaymentProvider) ResumeSubscription(_ string) error { return ErrInAppOnly }

// ChangePlan is not supported: the user confirms plan changes in the app.
func (p *PaymentProvider) ChangePlan(_ context.Context, _, _ string) (*external.SubscriptionSnapshot, error) {
	return nil, ErrInAppOnly
}

// UpdateSubscriptionPlan is not supported (see ChangePlan).
func (p *PaymentProvider) UpdateSubscriptionPlan(_, _ string) error { return ErrInAppOnly }
