package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	clerkadapter "budgero-server/internal/adapter/driven/clerk"
	"budgero-server/internal/adapter/driven/google"

	"github.com/labstack/echo/v4"
)

type fakeGoogleVerifier struct{ err error }

func (f fakeGoogleVerifier) Verify(_ context.Context, _ string) (*google.Identity, error) {
	if f.err != nil {
		return nil, f.err
	}
	return &google.Identity{Subject: "1", Email: "ana@example.com", FirstName: "Ana"}, nil
}

type fakeTicketIssuer struct {
	err   error
	email string
}

func (f *fakeTicketIssuer) SignInTicketForEmail(_ context.Context, email, _, _ string) (string, error) {
	f.email = email
	return "ticket-1", f.err
}

func postNativeGoogle(h *Handlers, body string) (status int, response string) {
	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/native/google", strings.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	if err := h.NativeGoogleSignIn(e.NewContext(req, rec)); err != nil {
		var he *echo.HTTPError
		if errors.As(err, &he) {
			return he.Code, ""
		}
		return 500, ""
	}
	return rec.Code, rec.Body.String()
}

func TestNativeGoogleSignIn(t *testing.T) {
	issuer := &fakeTicketIssuer{}
	h := &Handlers{googleVerifier: fakeGoogleVerifier{}, ticketIssuer: issuer}
	code, body := postNativeGoogle(h, `{"idToken":"tok"}`)
	if code != http.StatusOK || !strings.Contains(body, `"ticket":"ticket-1"`) || issuer.email != "ana@example.com" {
		t.Fatalf("got %d %q for %q", code, body, issuer.email)
	}
}

func TestNativeGoogleSignInRefusals(t *testing.T) {
	ok := fakeGoogleVerifier{}
	cases := []struct {
		name string
		h    *Handlers
		body string
		want int
	}{
		{"feature off", &Handlers{}, `{"idToken":"tok"}`, http.StatusNotFound},
		{"no token", &Handlers{googleVerifier: ok, ticketIssuer: &fakeTicketIssuer{}}, `{}`, http.StatusBadRequest},
		{"bad token", &Handlers{googleVerifier: fakeGoogleVerifier{err: google.ErrInvalidToken}, ticketIssuer: &fakeTicketIssuer{}}, `{"idToken":"tok"}`, http.StatusUnauthorized},
		{"unverified email on account", &Handlers{googleVerifier: ok, ticketIssuer: &fakeTicketIssuer{err: clerkadapter.ErrEmailNotVerified}}, `{"idToken":"tok"}`, http.StatusConflict},
		{"clerk down", &Handlers{googleVerifier: ok, ticketIssuer: &fakeTicketIssuer{err: errors.New("boom")}}, `{"idToken":"tok"}`, http.StatusInternalServerError},
	}
	for _, tc := range cases {
		if code, _ := postNativeGoogle(tc.h, tc.body); code != tc.want {
			t.Errorf("%s: want %d, got %d", tc.name, tc.want, code)
		}
	}
}
