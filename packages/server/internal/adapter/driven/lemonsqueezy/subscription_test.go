package lemonsqueezy

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"budgero-server/internal/config"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func jsonResponse(body string) *http.Response {
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": []string{"application/json"}},
		Body:       io.NopCloser(strings.NewReader(body)),
	}
}

// The invoices are requested while the subscription loads: the subscription
// response here is held back until the invoice request has arrived.
func TestGetSubscriptionLoadsInvoicesAlongsideTheSubscription(t *testing.T) {
	c := NewClientWithConfig(&config.Config{LemonSqueezy: config.LemonSqueezyConfig{APIKey: "k"}})
	invoicesRequested := make(chan struct{})
	c.httpClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/v1/subscription-invoices"):
			close(invoicesRequested)
			return jsonResponse(`{"data":[{"id":"9","attributes":{"status":"paid","total":400,"created_at":"2026-11-01T10:00:00.000000Z"}}]}`), nil
		case strings.HasPrefix(r.URL.Path, "/v1/subscriptions/"):
			select {
			case <-invoicesRequested:
			case <-time.After(2 * time.Second):
				t.Error("the invoice request did not start while the subscription was loading")
			}
			return jsonResponse(`{"data":{"id":"77","attributes":{"status":"active","variant_id":5,"variant_name":"Monthly"}}}`), nil
		case strings.HasPrefix(r.URL.Path, "/v1/variants/5"):
			return jsonResponse(`{"data":{"id":"5","attributes":{"name":"Monthly","price":400,"price_formatted":"$4.00","interval":"month","interval_count":1}}}`), nil
		}
		t.Errorf("unexpected request %s", r.URL)
		return jsonResponse(`{}`), nil
	})

	details, err := c.GetSubscription("77")
	if err != nil {
		t.Fatalf("GetSubscription: %v", err)
	}
	if details.Status != "active" || details.PriceFormatted != "$4.00" || details.Interval != "month" {
		t.Fatalf("details = %+v", details)
	}
	if details.LatestInvoice == nil || details.LatestInvoice.ID != "9" {
		t.Fatalf("latest invoice = %+v, want invoice 9", details.LatestInvoice)
	}
}

func TestGetSubscriptionFailsWhenTheSubscriptionRequestFails(t *testing.T) {
	c := NewClientWithConfig(&config.Config{LemonSqueezy: config.LemonSqueezyConfig{APIKey: "k"}})
	c.httpClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if strings.HasPrefix(r.URL.Path, "/v1/subscriptions/") {
			return &http.Response{StatusCode: http.StatusNotFound, Body: io.NopCloser(strings.NewReader(`{}`))}, nil
		}
		return jsonResponse(`{"data":[]}`), nil
	})

	if _, err := c.GetSubscription("77"); err == nil {
		t.Fatal("GetSubscription succeeded without a subscription")
	}
}
