package creem

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"github.com/rs/zerolog/log"
)

// GetSubscription fetches a subscription.
func (c *Client) GetSubscription(ctx context.Context, id string) (*Subscription, error) {
	var sub Subscription
	if err := c.do(ctx, http.MethodGet, "/v1/subscriptions", url.Values{"subscription_id": {id}}, nil, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// CancelSubscription schedules a cancel at the end of the period.
func (c *Client) CancelSubscription(ctx context.Context, id string) (*Subscription, error) {
	var sub Subscription
	body := map[string]string{"mode": "scheduled", "onExecute": "cancel"}
	if err := c.do(ctx, http.MethodPost, "/v1/subscriptions/"+url.PathEscape(id)+"/cancel", nil, body, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// ResumeSubscription resumes a paused subscription or one with a scheduled cancel.
func (c *Client) ResumeSubscription(ctx context.Context, id string) (*Subscription, error) {
	var sub Subscription
	if err := c.do(ctx, http.MethodPost, "/v1/subscriptions/"+url.PathEscape(id)+"/resume", nil, map[string]string{}, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// UpgradeSubscription switches the subscription to productID and charges the
// prorated difference now.
func (c *Client) UpgradeSubscription(ctx context.Context, id, productID string) (*Subscription, error) {
	var sub Subscription
	body := map[string]string{"product_id": productID, "update_behavior": "proration-charge-immediately"}
	if err := c.do(ctx, http.MethodPost, "/v1/subscriptions/"+url.PathEscape(id)+"/upgrade", nil, body, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// ListProducts returns all active products.
func (c *Client) ListProducts(ctx context.Context) ([]Product, error) {
	var out struct {
		Items []Product `json:"items"`
	}
	q := url.Values{"page_size": {"100"}, "status": {"active"}}
	if err := c.do(ctx, http.MethodGet, "/v1/products/search", q, nil, &out); err != nil {
		return nil, err
	}
	return out.Items, nil
}

// GetProduct fetches one product.
func (c *Client) GetProduct(ctx context.Context, id string) (*Product, error) {
	var p Product
	if err := c.do(ctx, http.MethodGet, "/v1/products/"+url.PathEscape(id), nil, nil, &p); err != nil {
		return nil, err
	}
	return &p, nil
}

// CreateCheckout starts a hosted checkout. metadata.user_id flows to the
// subscription and every webhook, which is how webhooks find the user.
func (c *Client) CreateCheckout(ctx context.Context, userID, email, productID, successURL string) (*Checkout, error) {
	body := map[string]interface{}{
		"product_id": productID,
		"metadata":   map[string]string{"user_id": userID},
	}
	if successURL != "" {
		body["success_url"] = successURL
	}
	if email != "" {
		body["customer"] = map[string]string{"email": email}
	}
	var co Checkout
	if err := c.do(ctx, http.MethodPost, "/v1/checkouts", nil, body, &co); err != nil {
		return nil, err
	}
	return &co, nil
}

// PortalURL returns the customer's billing portal link.
func (c *Client) PortalURL(ctx context.Context, customerID string) (string, error) {
	var out struct {
		Link string `json:"customer_portal_link"`
	}
	if err := c.do(ctx, http.MethodPost, "/v1/customers/billing", nil, map[string]string{"customer_id": customerID}, &out); err != nil {
		return "", err
	}
	return out.Link, nil
}

// ListCustomerTransactions returns a customer's transactions, newest first.
func (c *Client) ListCustomerTransactions(ctx context.Context, customerID string) ([]Transaction, error) {
	var out struct {
		Items []Transaction `json:"items"`
	}
	q := url.Values{"customer_id": {customerID}, "page_size": {"50"}}
	if err := c.do(ctx, http.MethodGet, "/v1/transactions/search", q, nil, &out); err != nil {
		return nil, err
	}
	sort.SliceStable(out.Items, func(i, j int) bool { return out.Items[i].CreatedAt.After(out.Items[j].CreatedAt.Time) })
	return out.Items, nil
}

// CreateWebhook registers a webhook endpoint and returns its ID and secret.
func (c *Client) CreateWebhook(ctx context.Context, name, endpoint string, events []string) (id, secret string, err error) {
	var out struct {
		ID     string `json:"id"`
		Secret string `json:"secret"`
	}
	body := map[string]interface{}{"name": name, "url": endpoint, "events": events}
	if err := c.do(ctx, http.MethodPost, "/v1/webhooks", nil, body, &out); err != nil {
		return "", "", err
	}
	return out.ID, out.Secret, nil
}

// VerifyWebhookSignature checks the creem-signature header: hex
// HMAC-SHA256(secret, raw body). Creem signs no timestamp, so a captured
// delivery can be replayed; that is harmless here because handlers re-read
// the subscription and write its current state.
func (c *Client) VerifyWebhookSignature(payload []byte, signature string) bool {
	if c.webhookSecret == "" {
		log.Warn().Msg("Creem webhook secret not configured; rejecting webhook")
		return false
	}
	return hmac.Equal([]byte(SignPayload(c.webhookSecret, payload)), []byte(strings.TrimSpace(signature)))
}

// SignPayload returns the creem-signature value for payload (tests, local QA).
func SignPayload(secret string, payload []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(payload)
	return hex.EncodeToString(mac.Sum(nil))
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
	return sign + symbol + strconv.Itoa(cents/100) + "." + leftPad2(cents%100)
}

func leftPad2(n int) string {
	if n < 10 {
		return "0" + strconv.Itoa(n)
	}
	return strconv.Itoa(n)
}
