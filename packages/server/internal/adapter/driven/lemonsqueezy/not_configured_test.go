package lemonsqueezy

import (
	"errors"
	"testing"

	"budgero-server/internal/config"
)

// A server without LEMONSQUEEZY_API_KEY must never call the API: the
// requests only fail with 401 and eat the IP's rate limit.
func TestClientWithoutKeySendsNothing(t *testing.T) {
	c := NewClientWithConfig(&config.Config{})
	if c.Configured() {
		t.Fatal("client without a key reports configured")
	}
	if _, err := c.GetProducts(); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("GetProducts err = %v, want ErrNotConfigured", err)
	}
	if _, err := NewProductCache(c).GetVariants(); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("GetVariants err = %v, want ErrNotConfigured", err)
	}
	if !NewClientWithConfig(&config.Config{LemonSqueezy: config.LemonSqueezyConfig{APIKey: "k"}}).Configured() {
		t.Fatal("client with a key reports not configured")
	}
}
