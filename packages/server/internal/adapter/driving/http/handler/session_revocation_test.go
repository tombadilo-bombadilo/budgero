package handler_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"budgero-server/internal/adapter/driving/http/handler"
	"budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/testkit"

	"github.com/labstack/echo/v4"
)

// A self-host password change (by the user or an admin reset) must sign out
// every token issued before it, not leave them valid until they expire.
func TestSelfHostPasswordChange_RevokesOlderTokens(t *testing.T) {
	_, queries, services, cfg := testkit.NewTestServices(t, true)
	middleware.InitSelfHostAuth(cfg)
	h := handler.NewHandlers(services, nil, handler.Options{SelfHost: true, Config: cfg})
	e := echo.New()

	const email = "rotate@example.com"
	userID := testkit.SeedUser(t, queries, email)
	if err := testkit.SeedCredentialWithPassword(t, queries, userID, "Password123", false); err != nil {
		t.Fatalf("SeedCredentialWithPassword() error = %v", err)
	}

	login := func(password string) string {
		t.Helper()
		body := `{"username":"` + email + `","password":"` + password + `"}`
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/local/login", strings.NewReader(body))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()
		if err := h.SelfHostLogin(e.NewContext(req, rec)); err != nil {
			t.Fatalf("SelfHostLogin() error = %v", err)
		}
		var resp struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil || resp.Token == "" {
			t.Fatalf("login response = %s (err %v)", rec.Body.String(), err)
		}
		return resp.Token
	}

	// status runs a request with the token through the real JWT middleware.
	protected := middleware.JWTMiddleware(cfg, services.Credential)(func(c echo.Context) error {
		return c.NoContent(http.StatusNoContent)
	})
	status := func(token string) int {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/profile", http.NoBody)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		if err := protected(e.NewContext(req, rec)); err != nil {
			var he *echo.HTTPError
			if errors.As(err, &he) {
				return he.Code
			}
			t.Fatalf("middleware error = %v", err)
		}
		return rec.Code
	}

	deviceA := login("Password123")
	deviceB := login("Password123")
	if got := status(deviceB); got != http.StatusNoContent {
		t.Fatalf("fresh token status = %d, want 204", got)
	}

	// Device A changes the password.
	body := `{"current_password":"Password123","new_password":"Password456"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/local/password", strings.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	setUserContext(c, userID)
	if err := h.SelfHostUpdatePassword(c); err != nil {
		t.Fatalf("SelfHostUpdatePassword() error = %v", err)
	}
	var changed struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &changed); err != nil || changed.Token == "" {
		t.Fatalf("password change response = %s (err %v)", rec.Body.String(), err)
	}

	if got := status(deviceA); got != http.StatusUnauthorized {
		t.Fatalf("device A old token status = %d, want 401", got)
	}
	if got := status(deviceB); got != http.StatusUnauthorized {
		t.Fatalf("device B old token status = %d, want 401", got)
	}
	if got := status(changed.Token); got != http.StatusNoContent {
		t.Fatalf("token from password change status = %d, want 204", got)
	}
	if _, err := middleware.ValidateSelfHostToken(c.Request().Context(), deviceB, services.Credential); err == nil {
		t.Fatal("ValidateSelfHostToken (WebSocket path) accepted a token from before the password change")
	}

	// An admin reset signs out the user's current token too.
	fresh := login("Password456")
	req = httptest.NewRequest(http.MethodPost, "/api/v1/admin/selfhost/users/"+userID+"/reset-password",
		strings.NewReader(`{"password":"Password789"}`))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec = httptest.NewRecorder()
	c = e.NewContext(req, rec)
	c.SetParamNames("id")
	c.SetParamValues(userID)
	if err := h.SelfHostResetUserPassword(c); err != nil {
		t.Fatalf("SelfHostResetUserPassword() error = %v", err)
	}
	if got := status(fresh); got != http.StatusUnauthorized {
		t.Fatalf("token after admin reset status = %d, want 401", got)
	}
	if got := status(login("Password789")); got != http.StatusNoContent {
		t.Fatalf("login after admin reset status = %d, want 204", got)
	}
}

// Tokens issued before token versions existed carry no version (0) and keep
// working until the user's first password change, so upgrading signs no one out.
func TestSelfHostLegacyTokenValidUntilPasswordChange(t *testing.T) {
	_, queries, services, cfg := testkit.NewTestServices(t, true)
	middleware.InitSelfHostAuth(cfg)

	userID := testkit.SeedUser(t, queries, "legacy@example.com")
	if err := testkit.SeedCredentialWithPassword(t, queries, userID, "Password123", false); err != nil {
		t.Fatalf("SeedCredentialWithPassword() error = %v", err)
	}
	legacy, err := middleware.GenerateSelfHostToken(userID, false, 0)
	if err != nil {
		t.Fatalf("GenerateSelfHostToken() error = %v", err)
	}
	ctx := t.Context()
	if _, err := middleware.ValidateSelfHostToken(ctx, legacy, services.Credential); err != nil {
		t.Fatalf("legacy token refused before any password change: %v", err)
	}
	if err := services.Credential.ResetPassword(ctx, userID, "Password456"); err != nil {
		t.Fatalf("ResetPassword() error = %v", err)
	}
	if _, err := middleware.ValidateSelfHostToken(ctx, legacy, services.Credential); err == nil {
		t.Fatal("legacy token still accepted after a password change")
	}
}
