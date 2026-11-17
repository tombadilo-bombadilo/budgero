package polar

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/rs/zerolog/log"
)

// GetSubscription fetches a subscription.
func (c *Client) GetSubscription(ctx context.Context, id string) (*Subscription, error) {
	var sub Subscription
	if err := c.do(ctx, http.MethodGet, "/v1/subscriptions/"+url.PathEscape(id), nil, nil, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

func (c *Client) patchSubscription(ctx context.Context, id string, body map[string]interface{}) (*Subscription, error) {
	var sub Subscription
	if err := c.do(ctx, http.MethodPatch, "/v1/subscriptions/"+url.PathEscape(id), nil, body, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// CancelSubscription cancels at the end of the current period.
func (c *Client) CancelSubscription(ctx context.Context, id string) (*Subscription, error) {
	return c.patchSubscription(ctx, id, map[string]interface{}{"cancel_at_period_end": true})
}

// UncancelSubscription undoes a cancel at period end.
func (c *Client) UncancelSubscription(ctx context.Context, id string) (*Subscription, error) {
	return c.patchSubscription(ctx, id, map[string]interface{}{"cancel_at_period_end": false})
}

// ChangeProduct switches the subscription to productID, invoicing the
// prorated difference now.
func (c *Client) ChangeProduct(ctx context.Context, id, productID string) (*Subscription, error) {
	return c.patchSubscription(ctx, id, map[string]interface{}{"product_id": productID, "proration_behavior": "invoice"})
}

// ListProducts returns active recurring products.
func (c *Client) ListProducts(ctx context.Context) ([]Product, error) {
	var out struct {
		Items []Product `json:"items"`
	}
	q := url.Values{"is_archived": {"false"}, "is_recurring": {"true"}, "limit": {"100"}}
	if err := c.do(ctx, http.MethodGet, "/v1/products/", q, nil, &out); err != nil {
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

// CreateCheckout starts a checkout session. The Budgero user ID is sent as
// metadata and as the external customer ID, which is how webhooks find the user.
// The first product is preselected; the others are offered alongside.
func (c *Client) CreateCheckout(ctx context.Context, userID, email string, productIDs []string, successURL, embedOrigin string) (string, error) {
	body := map[string]interface{}{
		"products":             productIDs,
		"external_customer_id": userID,
		"metadata":             map[string]string{"user_id": userID},
	}
	if email != "" {
		body["customer_email"] = email
	}
	if successURL != "" {
		body["success_url"] = successURL
	}
	if embedOrigin != "" {
		body["embed_origin"] = embedOrigin
	}
	var out struct {
		URL string `json:"url"`
	}
	if err := c.do(ctx, http.MethodPost, "/v1/checkouts/", nil, body, &out); err != nil {
		return "", err
	}
	return out.URL, nil
}

// DefaultCard returns the brand and last four digits of the customer's
// default card (or the first card), or "" when there is none.
func (c *Client) DefaultCard(ctx context.Context, customerID string) (brand, last4 string, err error) {
	var out struct {
		Items []struct {
			Type      string `json:"type"`
			IsDefault bool   `json:"is_default"`
			Metadata  struct {
				Brand string `json:"brand"`
				Last4 string `json:"last4"`
			} `json:"method_metadata"`
		} `json:"items"`
	}
	if err := c.do(ctx, http.MethodGet, "/v1/customers/"+url.PathEscape(customerID)+"/payment-methods", nil, nil, &out); err != nil {
		return "", "", err
	}
	for _, m := range out.Items {
		if m.Metadata.Last4 == "" {
			continue
		}
		if m.IsDefault || brand == "" {
			brand, last4 = m.Metadata.Brand, m.Metadata.Last4
		}
		if m.IsDefault {
			break
		}
	}
	return brand, last4, nil
}

// PortalURL creates a customer session and returns its portal link.
func (c *Client) PortalURL(ctx context.Context, customerID string) (string, error) {
	var out struct {
		URL string `json:"customer_portal_url"`
	}
	if err := c.do(ctx, http.MethodPost, "/v1/customer-sessions/", nil, map[string]string{"customer_id": customerID}, &out); err != nil {
		return "", err
	}
	return out.URL, nil
}

// ListSubscriptionOrders returns a subscription's orders, newest first.
func (c *Client) ListSubscriptionOrders(ctx context.Context, subscriptionID string) ([]Order, error) {
	var out struct {
		Items []Order `json:"items"`
	}
	q := url.Values{"subscription_id": {subscriptionID}, "limit": {"50"}, "sorting": {"-created_at"}}
	if err := c.do(ctx, http.MethodGet, "/v1/orders/", q, nil, &out); err != nil {
		return nil, err
	}
	return out.Items, nil
}

// CreateWebhook registers a raw-format webhook endpoint and returns its ID and secret.
func (c *Client) CreateWebhook(ctx context.Context, name, endpoint string, events []string) (id, secret string, err error) {
	var out struct {
		ID     string `json:"id"`
		Secret string `json:"secret"`
	}
	body := map[string]interface{}{"name": name, "url": endpoint, "format": "raw", "events": events}
	if err := c.do(ctx, http.MethodPost, "/v1/webhooks/endpoints", nil, body, &out); err != nil {
		return "", "", err
	}
	return out.ID, out.Secret, nil
}

// SignatureTolerance is how old a webhook timestamp may be.
const SignatureTolerance = 5 * time.Minute

// VerifyWebhook checks a Standard Webhooks signature, as Polar sends it:
// webhook-signature holds space-separated "v1,<base64 HMAC-SHA256>" values
// over "<webhook-id>.<webhook-timestamp>.<body>", keyed with the endpoint
// secret (see signingKey).
func (c *Client) VerifyWebhook(payload []byte, id, timestamp, signatures string) bool {
	if c.webhookSecret == "" {
		log.Warn().Msg("Polar webhook secret not configured; rejecting webhook")
		return false
	}
	if id == "" || timestamp == "" || signatures == "" {
		return false
	}
	unix, err := strconv.ParseInt(timestamp, 10, 64)
	if err != nil {
		return false
	}
	age := c.now().Sub(time.Unix(unix, 0))
	if age > SignatureTolerance || age < -SignatureTolerance {
		return false
	}
	expected := SignPayload(c.webhookSecret, id, timestamp, payload)
	for _, sig := range strings.Fields(signatures) {
		version, value, ok := strings.Cut(sig, ",")
		if ok && version == "v1" && hmac.Equal([]byte(value), []byte(expected)) {
			return true
		}
	}
	return false
}

// signingKey derives the HMAC key from an endpoint secret. Standard Webhooks
// secrets ("whsec_<base64>") carry the key base64-encoded; other secrets
// are used as raw bytes (as Polar's SDK does).
func signingKey(secret string) []byte {
	if rest, ok := strings.CutPrefix(secret, "whsec_"); ok {
		if key, err := base64.StdEncoding.DecodeString(rest); err == nil {
			return key
		}
	}
	return []byte(secret)
}

// SignPayload returns the base64 v1 signature (tests, local QA).
func SignPayload(secret, id, timestamp string, payload []byte) string {
	mac := hmac.New(sha256.New, signingKey(secret))
	mac.Write([]byte(id + "." + timestamp + "."))
	mac.Write(payload)
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}
