// Package clerk issues short-lived Clerk sign-in tickets for native Google sign-in.
package clerk

import (
	"context"
	"errors"
	"strings"

	"budgero-server/internal/config"

	"github.com/clerk/clerk-sdk-go/v2"
	"github.com/clerk/clerk-sdk-go/v2/signintoken"
	"github.com/clerk/clerk-sdk-go/v2/user"
)

// ErrEmailNotVerified means a Clerk account holds the email but never proved
// it owns it, so the email must not open that account.
var ErrEmailNotVerified = errors.New("email is not verified on the existing account")

// TicketIssuer issues short-lived Clerk sign-in tickets for verified emails.
type TicketIssuer struct{}

// NewTicketIssuer creates a TicketIssuer configured with the Clerk secret key.
func NewTicketIssuer(cfg *config.Config) *TicketIssuer {
	if cfg != nil && cfg.Auth.ClerkSecretKey != "" {
		clerk.SetKey(cfg.Auth.ClerkSecretKey)
	}
	return &TicketIssuer{}
}

// SignInTicketForEmail returns a short-lived Clerk sign-in ticket for the
// account that owns email, and creates the account when there is none. The
// caller must have proved that the person owns the email.
func (p *TicketIssuer) SignInTicketForEmail(ctx context.Context, email, firstName, lastName string) (string, error) {
	userID, err := p.findUserByVerifiedEmail(ctx, email)
	if err != nil {
		return "", err
	}
	if userID == "" {
		params := &user.CreateParams{
			EmailAddresses:          &[]string{email},
			SkipPasswordRequirement: clerk.Bool(true),
		}
		if firstName != "" {
			params.FirstName = clerk.String(firstName)
		}
		if lastName != "" {
			params.LastName = clerk.String(lastName)
		}
		created, createErr := user.Create(ctx, params)
		if createErr != nil {
			return "", createErr
		}
		userID = created.ID
	}
	token, err := signintoken.Create(ctx, &signintoken.CreateParams{
		UserID:           clerk.String(userID),
		ExpiresInSeconds: clerk.Int64(60),
	})
	if err != nil {
		return "", err
	}
	return token.Token, nil
}

func (p *TicketIssuer) findUserByVerifiedEmail(ctx context.Context, email string) (string, error) {
	list, err := user.List(ctx, &user.ListParams{EmailAddresses: []string{email}})
	if err != nil {
		return "", err
	}
	unverified := false
	for _, u := range list.Users {
		for _, ea := range u.EmailAddresses {
			if !strings.EqualFold(ea.EmailAddress, email) {
				continue
			}
			if ea.Verification != nil && ea.Verification.Status == "verified" {
				return u.ID, nil
			}
			unverified = true
		}
	}
	if unverified {
		return "", ErrEmailNotVerified
	}
	return "", nil
}
