package routes_test

import (
	"net/http"
	"testing"
)

// Admin access follows the stored flag on every request, not the role the
// user had when they logged in.
func TestSelfHostAdminRoutes_FollowCurrentRole(t *testing.T) {
	env := newKeyEnv(t, true)
	const (
		users      = "/api/v1/admin/selfhost/users"
		newAdmin   = `{"name":"Back","email":"back@example.com","password":"Password123","isAdmin":true}`
		ownProfile = "/api/v1/profile"
	)
	setAdmin := func(enabled bool) {
		t.Helper()
		if err := env.services.Credential.SetAdmin(t.Context(), env.userID, enabled); err != nil {
			t.Fatalf("SetAdmin(%v): %v", enabled, err)
		}
	}

	setAdmin(true)
	var session struct {
		Token string `json:"token"`
	}
	decode(t, env.expect(http.MethodPost, "/api/v1/auth/local/login", "",
		`{"username":"cli@example.com","password":"Password123"}`, http.StatusOK), &session)

	env.expect(http.MethodGet, users, session.Token, "", http.StatusOK)

	setAdmin(false)
	env.expect(http.MethodGet, users, session.Token, "", http.StatusForbidden)
	env.expect(http.MethodPost, users, session.Token, newAdmin, http.StatusForbidden)
	env.expect(http.MethodGet, "/api/v1/admin/database/tables", session.Token, "", http.StatusForbidden)
	env.expect(http.MethodGet, "/api/v1/admin/selfhost/database/download", session.Token, "", http.StatusForbidden)
	// The session itself stays valid for the user's own data.
	env.expect(http.MethodGet, ownProfile, session.Token, "", http.StatusOK)

	setAdmin(true)
	env.expect(http.MethodGet, users, session.Token, "", http.StatusOK)
}
