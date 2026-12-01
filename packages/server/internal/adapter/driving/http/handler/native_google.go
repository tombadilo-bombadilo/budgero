package handler

import (
	"context"
	"errors"
	"net/http"

	clerkadapter "budgero-server/internal/adapter/driven/clerk"
	"budgero-server/internal/adapter/driven/google"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// Native Google sign-in for the mobile app. The app gets a Google ID token
// from the phone's account picker; Clerk's own endpoint refuses those tokens
// from a native client, so the server checks the token with Google's keys and
// hands back a one-time Clerk sign-in ticket for the account with that email.

type googleTokenVerifier interface {
	Verify(ctx context.Context, token string) (*google.Identity, error)
}

type signInTicketIssuer interface {
	SignInTicketForEmail(ctx context.Context, email, firstName, lastName string) (string, error)
}

// NativeGoogleSignInRequest carries the Google ID token from the app.
type NativeGoogleSignInRequest struct {
	IDToken string `json:"idToken"`
}

// NativeGoogleSignIn swaps a Google ID token for a Clerk sign-in ticket.
func (h *Handlers) NativeGoogleSignIn(c echo.Context) error {
	if h.googleVerifier == nil || h.ticketIssuer == nil {
		return echo.NewHTTPError(http.StatusNotFound, "not found")
	}
	var req NativeGoogleSignInRequest
	if err := c.Bind(&req); err != nil || req.IDToken == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	ctx := c.Request().Context()
	identity, err := h.googleVerifier.Verify(ctx, req.IDToken)
	if err != nil {
		log.Info().Err(err).Msg("native google sign-in: token refused")
		return echo.NewHTTPError(http.StatusUnauthorized, "invalid google token")
	}
	ticket, err := h.ticketIssuer.SignInTicketForEmail(ctx, identity.Email, identity.FirstName, identity.LastName)
	if errors.Is(err, clerkadapter.ErrEmailNotVerified) {
		return echo.NewHTTPError(http.StatusConflict, "email not verified on existing account")
	}
	if err != nil {
		return internalErr("failed to start sign-in", err)
	}
	return c.JSON(http.StatusOK, map[string]string{"ticket": ticket})
}
