package paddle

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
)

// GetSubscription fetches a subscription.
func (c *Client) GetSubscription(ctx context.Context, subscriptionID string) (*Subscription, error) {
	var sub Subscription
	if err := c.do(ctx, http.MethodGet, "/subscriptions/"+url.PathEscape(subscriptionID), nil, nil, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// CancelSubscription schedules a cancel at the end of the billing period.
func (c *Client) CancelSubscription(ctx context.Context, subscriptionID string) (*Subscription, error) {
	var sub Subscription
	body := map[string]string{"effective_from": "next_billing_period"}
	if err := c.do(ctx, http.MethodPost, "/subscriptions/"+url.PathEscape(subscriptionID)+"/cancel", nil, body, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// ResumeSubscription removes a scheduled cancel (or pause), so the
// subscription renews again.
func (c *Client) ResumeSubscription(ctx context.Context, subscriptionID string) (*Subscription, error) {
	var sub Subscription
	body := map[string]interface{}{"scheduled_change": nil}
	if err := c.do(ctx, http.MethodPatch, "/subscriptions/"+url.PathEscape(subscriptionID), nil, body, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// UpdateSubscriptionPlan switches the subscription to priceID and charges the
// prorated difference now (Lemon Squeezy's invoice_immediately).
func (c *Client) UpdateSubscriptionPlan(ctx context.Context, subscriptionID, priceID string) (*Subscription, error) {
	var sub Subscription
	body := map[string]interface{}{
		"items":                  []map[string]interface{}{{"price_id": priceID, "quantity": 1}},
		"proration_billing_mode": "prorated_immediately",
	}
	if err := c.do(ctx, http.MethodPatch, "/subscriptions/"+url.PathEscape(subscriptionID), nil, body, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// ListPrices returns all active prices with their product.
func (c *Client) ListPrices(ctx context.Context) ([]Price, error) {
	var prices []Price
	q := url.Values{"status": {"active"}, "include": {"product"}, "per_page": {"200"}}
	if err := c.do(ctx, http.MethodGet, "/prices", q, nil, &prices); err != nil {
		return nil, err
	}
	return prices, nil
}

// GetPrice fetches one price with its product.
func (c *Client) GetPrice(ctx context.Context, priceID string) (*Price, error) {
	var price Price
	q := url.Values{"include": {"product"}}
	if err := c.do(ctx, http.MethodGet, "/prices/"+url.PathEscape(priceID), q, nil, &price); err != nil {
		return nil, err
	}
	return &price, nil
}

// ListSubscriptionTransactions returns a subscription's transactions, newest first.
func (c *Client) ListSubscriptionTransactions(ctx context.Context, subscriptionID string) ([]Transaction, error) {
	var txns []Transaction
	q := url.Values{
		"subscription_id": {subscriptionID},
		"order_by":        {"created_at[DESC]"},
		"per_page":        {"50"},
	}
	if err := c.do(ctx, http.MethodGet, "/transactions", q, nil, &txns); err != nil {
		return nil, err
	}
	return txns, nil
}

// GetInvoiceURL returns a temporary (about an hour) link to a transaction's
// invoice PDF.
func (c *Client) GetInvoiceURL(ctx context.Context, transactionID string) (string, error) {
	var out struct {
		URL string `json:"url"`
	}
	if err := c.do(ctx, http.MethodGet, "/transactions/"+url.PathEscape(transactionID)+"/invoice", nil, nil, &out); err != nil {
		return "", err
	}
	return out.URL, nil
}

// CreatePortalURL creates a customer portal session and returns its overview
// link. subscriptionID (optional) adds deep links for that subscription.
func (c *Client) CreatePortalURL(ctx context.Context, customerID, subscriptionID string) (string, error) {
	body := map[string]interface{}{}
	if subscriptionID != "" {
		body["subscription_ids"] = []string{subscriptionID}
	}
	var out struct {
		URLs struct {
			General struct {
				Overview string `json:"overview"`
			} `json:"general"`
		} `json:"urls"`
	}
	if err := c.do(ctx, http.MethodPost, "/customers/"+url.PathEscape(customerID)+"/portal-sessions", nil, body, &out); err != nil {
		return "", err
	}
	if out.URLs.General.Overview == "" {
		return "", fmt.Errorf("paddle: portal session has no overview URL")
	}
	return out.URLs.General.Overview, nil
}

// findOrCreateCustomer returns the Paddle customer for email, creating it when
// missing. Paddle customers are unique per email.
func (c *Client) findOrCreateCustomer(ctx context.Context, email string) (string, error) {
	email = strings.TrimSpace(email)
	lookup := func() (string, error) {
		var customers []Customer
		if err := c.do(ctx, http.MethodGet, "/customers", url.Values{"email": {email}}, nil, &customers); err != nil {
			return "", err
		}
		for _, cu := range customers {
			if strings.EqualFold(cu.Email, email) {
				return cu.ID, nil
			}
		}
		return "", nil
	}
	if id, err := lookup(); err != nil || id != "" {
		return id, err
	}
	var created Customer
	err := c.do(ctx, http.MethodPost, "/customers", nil, map[string]string{"email": email}, &created)
	if IsAPIErrorCode(err, "customer_already_exists") {
		return lookup()
	}
	if err != nil {
		return "", err
	}
	return created.ID, nil
}

// CreateCheckoutTransaction creates the transaction an overlay checkout opens.
// custom_data.user_id is copied by Paddle onto the subscription, which is how
// webhooks find the user.
func (c *Client) CreateCheckoutTransaction(ctx context.Context, userID, email, priceID string) (*Transaction, error) {
	body := map[string]interface{}{
		"items":       []map[string]interface{}{{"price_id": priceID, "quantity": 1}},
		"custom_data": map[string]string{"user_id": userID},
	}
	if email != "" {
		customerID, err := c.findOrCreateCustomer(ctx, email)
		if err != nil {
			return nil, fmt.Errorf("paddle: customer for checkout: %w", err)
		}
		if customerID != "" {
			body["customer_id"] = customerID
		}
	}
	var txn Transaction
	if err := c.do(ctx, http.MethodPost, "/transactions", nil, body, &txn); err != nil {
		return nil, err
	}
	return &txn, nil
}

// sortPrices orders prices for the plan picker: cheapest first.
func sortPrices(prices []Price) {
	sort.SliceStable(prices, func(i, j int) bool {
		return prices[i].UnitPrice.Cents() < prices[j].UnitPrice.Cents()
	})
}
