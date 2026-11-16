package handler

import (
	"context"
	"testing"

	"budgero-server/internal/config"
	"budgero-server/internal/domain"
)

func TestCheckoutEmail(t *testing.T) {
	h := &Handlers{cfg: &config.Config{}}
	ctx := context.Background()

	if got := h.checkoutEmail(ctx, &domain.User{ID: "user_1", Email: "real@example.com"}); got != "real@example.com" {
		t.Errorf("real email: got %q", got)
	}
	// No Clerk to resolve the placeholder: send no email rather than the
	// placeholder, so the checkout asks the customer.
	if got := h.checkoutEmail(ctx, &domain.User{ID: "user_1", Email: "user_1@clerk.user"}); got != "" {
		t.Errorf("placeholder: got %q, want empty", got)
	}
}
