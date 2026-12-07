package routes_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"budgero-server/internal/adapter/driven/sqlite/sqlc"
	"budgero-server/internal/adapter/driving/http/handler"
	"budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/adapter/driving/http/routes"
	synchub "budgero-server/internal/adapter/driving/http/websocket"
	"budgero-server/internal/application"
	"budgero-server/internal/testkit"

	"github.com/gorilla/websocket"
	"github.com/labstack/echo/v4"
)

// keyEnv is a full route stack (real middleware, hub and SQLite) with one
// user who owns two spaces: keySpace (the keys' space) and primary (the
// user's primary space, which keys must never reach).
type keyEnv struct {
	t        *testing.T
	selfHost bool
	e        *echo.Echo
	db       *sql.DB
	queries  *sqlc.Queries
	services *application.Services
	hub      *synchub.Hub
	userID   string
	keySpace string
	primary  string
	login    string // self-host login token ("" in cloud mode)
}

func newKeyEnv(t *testing.T, selfHost bool) *keyEnv {
	t.Helper()
	db, queries, services, cfg := testkit.NewTestServices(t, selfHost)
	if selfHost {
		middleware.InitSelfHostAuth(cfg)
	}
	ml, err := synchub.NewMutationLog(db)
	if err != nil {
		t.Fatalf("NewMutationLog: %v", err)
	}
	hub := synchub.NewHub(ml)
	go hub.Run()
	e := echo.New()
	h := handler.NewHandlers(services, hub, handler.Options{SelfHost: selfHost, Config: cfg})
	routes.SetupRoutes(e, h, services, routes.Options{SelfHost: selfHost, Config: cfg})

	env := &keyEnv{t: t, selfHost: selfHost, e: e, db: db, queries: queries, services: services, hub: hub}
	env.userID = testkit.SeedUser(t, queries, "cli@example.com")
	env.keySpace = testkit.SeedSpace(t, db, queries, env.userID, "Household")
	env.primary = testkit.SeedSpace(t, db, queries, env.userID, "Primary") // SeedSpace makes the last one primary
	if selfHost {
		if err := testkit.SeedCredentialWithPassword(t, queries, env.userID, "Password123", false); err != nil {
			t.Fatal(err)
		}
		version, err := services.Credential.TokenVersion(context.Background(), env.userID)
		if err != nil {
			t.Fatal(err)
		}
		if env.login, err = middleware.GenerateSelfHostToken(env.userID, false, version); err != nil {
			t.Fatal(err)
		}
	}
	return env
}

func (env *keyEnv) newKey(rights string) (string, string) {
	env.t.Helper()
	raw, key, err := env.services.AccessKey.Create(context.Background(), env.userID, env.keySpace, "cli "+rights, rights, false)
	if err != nil {
		env.t.Fatalf("create key: %v", err)
	}
	return raw, key.ID
}

func (env *keyEnv) do(method, path, bearer, body string) *httptest.ResponseRecorder {
	env.t.Helper()
	var r io.Reader = http.NoBody
	if body != "" {
		r = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, path, r)
	req.RemoteAddr = "192.0.2.10:1234"
	if body != "" {
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	env.e.ServeHTTP(rec, req)
	return rec
}

func (env *keyEnv) expect(method, path, bearer, body string, want int) *httptest.ResponseRecorder {
	env.t.Helper()
	rec := env.do(method, path, bearer, body)
	if rec.Code != want {
		env.t.Errorf("%s %s = %d (%s), want %d", method, path, rec.Code, strings.TrimSpace(rec.Body.String()), want)
	}
	return rec
}

func decode(t *testing.T, rec *httptest.ResponseRecorder, v any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), v); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
}

func modes() []bool { return []bool{false, true} }

func modeName(selfHost bool) string {
	if selfHost {
		return "selfhost"
	}
	return "cloud"
}

func TestAccessKeyRoutesRegistered(t *testing.T) {
	for _, selfHost := range modes() {
		env := newKeyEnv(t, selfHost)
		for _, r := range []struct{ method, path string }{
			{"POST", "/api/v1/access-keys"},
			{"GET", "/api/v1/access-keys"},
			{"DELETE", "/api/v1/access-keys/:id"},
			{"GET", "/api/v1/access-keys/self"},
			{"POST", "/api/v1/access-keys/pairings"},
			{"GET", "/api/v1/access-keys/pairings/:lookupId"},
		} {
			if !hasRoute(env.e, r.method, r.path) {
				t.Errorf("%s: %s %s not registered", modeName(selfHost), r.method, r.path)
			}
		}
	}
}

// Key management with a login, end to end (self-host: the test can mint a
// login token; cloud logins are Clerk tokens and take the same route).
func TestAccessKeyManagementWithLogin(t *testing.T) {
	env := newKeyEnv(t, true)

	rec := env.expect("POST", "/api/v1/access-keys", env.login,
		`{"spaceId":"`+env.keySpace+`","name":"Laptop","rights":"write","allowDestructive":true}`, http.StatusCreated)
	var created struct {
		Key       string         `json:"key"`
		AccessKey map[string]any `json:"accessKey"`
	}
	decode(t, rec, &created)
	if !strings.HasPrefix(created.Key, "bgk_") {
		t.Fatalf("key = %q", created.Key)
	}
	for _, field := range []string{"id", "name", "spaceId", "rights", "allowDestructive", "createdAt", "lastUsedAt", "revokedAt"} {
		if _, ok := created.AccessKey[field]; !ok {
			t.Errorf("accessKey lacks %q: %v", field, created.AccessKey)
		}
	}
	if _, ok := created.AccessKey["keyHash"]; ok {
		t.Error("accessKey exposes its hash")
	}
	keyID, _ := created.AccessKey["id"].(string)

	env.expect("POST", "/api/v1/access-keys", env.login, `{"spaceId":"`+env.keySpace+`","name":"","rights":"read"}`, http.StatusBadRequest)
	stranger := testkit.SeedUser(t, env.queries, "stranger@example.com")
	foreign := testkit.SeedSpace(t, env.db, env.queries, stranger, "Foreign")
	env.expect("POST", "/api/v1/access-keys", env.login, `{"spaceId":"`+foreign+`","name":"x","rights":"read"}`, http.StatusForbidden)

	var list struct {
		AccessKeys []map[string]any `json:"accessKeys"`
	}
	decode(t, env.expect("GET", "/api/v1/access-keys", env.login, "", http.StatusOK), &list)
	if len(list.AccessKeys) != 1 || list.AccessKeys[0]["id"] != keyID {
		t.Fatalf("list = %+v", list)
	}

	// The key checks itself; a login can't use /self.
	var self struct {
		AccessKey map[string]any `json:"accessKey"`
		UserID    string         `json:"userId"`
	}
	decode(t, env.expect("GET", "/api/v1/access-keys/self", created.Key, "", http.StatusOK), &self)
	if self.UserID != env.userID || self.AccessKey["id"] != keyID || self.AccessKey["spaceId"] != env.keySpace {
		t.Fatalf("self = %+v", self)
	}
	env.expect("GET", "/api/v1/access-keys/self", env.login, "", http.StatusForbidden)

	// Management routes refuse keys, even write keys.
	env.expect("GET", "/api/v1/access-keys", created.Key, "", http.StatusForbidden)
	env.expect("POST", "/api/v1/access-keys", created.Key, `{"spaceId":"`+env.keySpace+`","name":"x","rights":"read"}`, http.StatusForbidden)
	env.expect("POST", "/api/v1/access-keys/pairings", created.Key, `{}`, http.StatusForbidden)
	env.expect("DELETE", "/api/v1/access-keys/"+keyID, created.Key, "", http.StatusForbidden)

	// Pairing: upload with the login, fetch once without auth.
	lookup := strings.Repeat("0f", 32)
	rec = env.expect("POST", "/api/v1/access-keys/pairings", env.login,
		`{"lookupId":"`+lookup+`","ciphertext":"c2VjcmV0","accessKeyId":"`+keyID+`"}`, http.StatusCreated)
	var pairing struct {
		ExpiresAt string `json:"expiresAt"`
	}
	decode(t, rec, &pairing)
	if exp, err := time.Parse(time.RFC3339, pairing.ExpiresAt); err != nil || time.Until(exp) < 9*time.Minute || time.Until(exp) > 11*time.Minute {
		t.Errorf("expiresAt = %q", pairing.ExpiresAt)
	}
	var got struct {
		Ciphertext string `json:"ciphertext"`
	}
	decode(t, env.expect("GET", "/api/v1/access-keys/pairings/"+lookup, "", "", http.StatusOK), &got)
	if got.Ciphertext != "c2VjcmV0" {
		t.Fatalf("ciphertext = %q", got.Ciphertext)
	}
	env.expect("GET", "/api/v1/access-keys/pairings/"+lookup, "", "", http.StatusNotFound)
	env.expect("POST", "/api/v1/access-keys/pairings", env.login,
		`{"lookupId":"BAD","ciphertext":"c2VjcmV0","accessKeyId":"`+keyID+`"}`, http.StatusBadRequest)

	// Revoke: 204, then the key answers 401 invalid_access_key.
	env.expect("DELETE", "/api/v1/access-keys/"+keyID, env.login, "", http.StatusNoContent)
	env.expect("DELETE", "/api/v1/access-keys/does-not-exist", env.login, "", http.StatusNotFound)
	rec = env.expect("GET", "/api/v1/profile", created.Key, "", http.StatusUnauthorized)
	if strings.TrimSpace(rec.Body.String()) != `{"error":"invalid_access_key"}` {
		t.Errorf("revoked key body = %s", rec.Body.String())
	}
}

func TestAccessKeyScopeAndRights(t *testing.T) {
	for _, selfHost := range modes() {
		t.Run(modeName(selfHost), func(t *testing.T) {
			env := newKeyEnv(t, selfHost)
			read, _ := env.newKey("read")
			write, _ := env.newKey("write")

			// Profile works and points at the key's space.
			var profile map[string]any
			decode(t, env.expect("GET", "/api/v1/profile", read, "", http.StatusOK), &profile)
			if profile["primary_space_id"] != env.keySpace {
				t.Errorf("primary_space_id = %v, want the key's space %s", profile["primary_space_id"], env.keySpace)
			}
			if profile["is_admin"] == true {
				t.Error("key profile says admin")
			}

			// Only the key's space is listed.
			var spaces []map[string]any
			decode(t, env.expect("GET", "/api/v1/budget-spaces", read, "", http.StatusOK), &spaces)
			if len(spaces) != 1 || spaces[0]["space_id"] != env.keySpace {
				t.Errorf("budget-spaces = %v, want only %s", spaces, env.keySpace)
			}

			// Without ?space_id= a key lands in its own space, not the primary one.
			var state map[string]any
			decode(t, env.expect("GET", "/api/v1/database/state", read, "", http.StatusOK), &state)
			if state["space_id"] != env.keySpace {
				t.Errorf("database/state space = %v, want %s", state["space_id"], env.keySpace)
			}
			env.expect("GET", "/api/v1/database/state?space_id="+env.keySpace, read, "", http.StatusOK)

			// Naming another space is refused, in the query or the path.
			env.expect("GET", "/api/v1/database/state?space_id="+env.primary, read, "", http.StatusForbidden)
			env.expect("GET", "/api/v1/sync/mutations?space_id="+env.primary, write, "", http.StatusForbidden)
			env.expect("GET", "/api/v1/budget-spaces/"+env.primary+"/members", read, "", http.StatusForbidden)
			env.expect("GET", "/api/v1/budget-spaces/"+env.keySpace+"/members", read, "", http.StatusOK)

			// Read keys: every state-changing route is refused.
			env.expect("POST", "/api/v1/database/blob", read, "", http.StatusForbidden)
			env.expect("PUT", "/api/v1/push/queue/any", read, `{"status":"processed"}`, http.StatusForbidden)
			env.expect("DELETE", "/api/v1/push/queue", read, "", http.StatusForbidden)
			env.expect("PUT", "/api/v1/profile", read, `{"name":"x"}`, http.StatusForbidden)

			// Write keys: snapshot upload and push acks pass the key checks;
			// account-level routes don't.
			if rec := env.do("POST", "/api/v1/database/blob", write, ""); rec.Code == http.StatusForbidden || rec.Code == http.StatusUnauthorized {
				t.Errorf("write key blob upload = %d (%s), want past auth", rec.Code, rec.Body.String())
			}
			env.expect("DELETE", "/api/v1/push/queue", write, "", http.StatusForbidden)
			env.expect("PUT", "/api/v1/profile", write, `{"name":"x"}`, http.StatusForbidden)
			env.expect("POST", "/api/v1/budget-spaces", write, `{"display_name":"x"}`, http.StatusForbidden)
			env.expect("DELETE", "/api/v1/budget-spaces/"+env.keySpace, write, "", http.StatusForbidden)
			env.expect("POST", "/api/v1/push/token", write, "", http.StatusForbidden)
			env.expect("GET", "/api/v1/admin/stats", write, "", http.StatusForbidden)
			if selfHost {
				env.expect("POST", "/api/v1/auth/local/password", write, `{}`, http.StatusForbidden)
			}

			// Push acks only for the key's space.
			ctx := context.Background()
			own, err := env.services.Push.QueueMutation(ctx, env.userID, env.keySpace, "m-own", "payload")
			if err != nil {
				t.Fatal(err)
			}
			other, err := env.services.Push.QueueMutation(ctx, env.userID, env.primary, "m-other", "payload")
			if err != nil {
				t.Fatal(err)
			}
			env.expect("PUT", "/api/v1/push/queue/"+other, write, `{"status":"processed"}`, http.StatusForbidden)
			env.expect("PUT", "/api/v1/push/queue/"+own, write, `{"status":"processed"}`, http.StatusOK)
			env.expect("PUT", "/api/v1/push/queue/missing", write, `{"status":"processed"}`, http.StatusNotFound)
			var queue struct {
				Items []map[string]any `json:"items"`
			}
			decode(t, env.expect("GET", "/api/v1/push/queue", read, "", http.StatusOK), &queue)
			for _, item := range queue.Items {
				if item["space_id"] != env.keySpace {
					t.Errorf("push queue shows item of space %v", item["space_id"])
				}
			}
		})
	}
}

func TestAccessKeyBlockedUserRefused(t *testing.T) {
	for _, selfHost := range modes() {
		env := newKeyEnv(t, selfHost)
		read, _ := env.newKey("read")
		if _, err := env.db.Exec(`UPDATE users SET is_blocked = 1 WHERE id = ?`, env.userID); err != nil {
			t.Fatal(err)
		}
		env.expect("GET", "/api/v1/profile", read, "", http.StatusForbidden)
	}
}

func TestAccessKeyFailedLookupsRateLimited(t *testing.T) {
	for _, selfHost := range modes() {
		env := newKeyEnv(t, selfHost)
		good, _ := env.newKey("read")
		bad := "bgk_" + strings.Repeat("x", 43)
		for i := 0; i < middleware.AccessKeyFailuresPerMinute; i++ {
			rec := env.expect("GET", "/api/v1/profile", bad, "", http.StatusUnauthorized)
			if strings.TrimSpace(rec.Body.String()) != `{"error":"invalid_access_key"}` {
				t.Fatalf("unknown key body = %s", rec.Body.String())
			}
		}
		env.expect("GET", "/api/v1/profile", bad, "", http.StatusTooManyRequests)
		// The IP is locked out of key auth for now; logins are unaffected.
		env.expect("GET", "/api/v1/profile", good, "", http.StatusTooManyRequests)
		if selfHost {
			env.expect("GET", "/api/v1/profile", env.login, "", http.StatusOK)
		}
	}
}

func TestPairingFetchRateLimited(t *testing.T) {
	env := newKeyEnv(t, false)
	for i := 0; i < middleware.PairingFetchesPerMinute; i++ {
		env.expect("GET", "/api/v1/access-keys/pairings/"+strings.Repeat("a", 64), "", "", http.StatusNotFound)
	}
	env.expect("GET", "/api/v1/access-keys/pairings/"+strings.Repeat("a", 64), "", "", http.StatusTooManyRequests)
}

// --- WebSocket ---

func (env *keyEnv) dial(srv *httptest.Server, query string) (*websocket.Conn, *http.Response, error) {
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws/sync?" + query
	conn, resp, err := websocket.DefaultDialer.Dial(url, http.Header{"Origin": {"http://localhost:5173"}})
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	return conn, resp, err
}

// readUntil reads frames until one has the wanted type.
func readUntil(t *testing.T, conn *websocket.Conn, wantType string) map[string]any {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		var msg map[string]any
		if err := conn.ReadJSON(&msg); err != nil {
			t.Fatalf("waiting for %s: %v", wantType, err)
		}
		if msg["type"] == wantType {
			return msg
		}
	}
}

func TestAccessKeyWebSocketReadOnly(t *testing.T) {
	for _, selfHost := range modes() {
		t.Run(modeName(selfHost), func(t *testing.T) {
			env := newKeyEnv(t, selfHost)
			srv := httptest.NewServer(env.e)
			defer srv.Close()
			read, _ := env.newKey("read")
			write, _ := env.newKey("write")

			// Unknown key, other space.
			if _, resp, err := env.dial(srv, "token=bgk_"+strings.Repeat("z", 43)); err == nil || resp == nil || resp.StatusCode != http.StatusUnauthorized {
				t.Fatalf("unknown key dial = %v, %v", resp, err)
			}
			if _, resp, err := env.dial(srv, "token="+read+"&space_id="+env.primary); err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
				t.Fatalf("other space dial = %v, %v", resp, err)
			}

			conn, _, err := env.dial(srv, "token="+read)
			if err != nil {
				t.Fatalf("dial read key: %v", err)
			}
			defer func() { _ = conn.Close() }()
			state := readUntil(t, conn, "sync_state_changed")
			if state["space_id"] != env.keySpace && state["spaceId"] != env.keySpace {
				t.Logf("initial state frame: %v", state)
			}
			mutation := `{"type":"mutation","id":"m-read","baseVersion":0,"encryptedPayload":"x","timestamp":"2026-01-01T00:00:00Z"}`
			if err := conn.WriteMessage(websocket.TextMessage, []byte(mutation)); err != nil {
				t.Fatal(err)
			}
			nack := readUntil(t, conn, "mutation_nack")
			if nack["code"] != "forbidden" || nack["id"] != "m-read" {
				t.Fatalf("nack = %v", nack)
			}
			// Catch-up still works for a read key.
			if err := conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"catch_up_request","sinceVersion":0}`)); err != nil {
				t.Fatal(err)
			}
			readUntil(t, conn, "catch_up_response")

			// A write key appends.
			wconn, _, err := env.dial(srv, "token="+write+"&space_id="+env.keySpace)
			if err != nil {
				t.Fatalf("dial write key: %v", err)
			}
			defer func() { _ = wconn.Close() }()
			if err := wconn.WriteMessage(websocket.TextMessage, []byte(strings.Replace(mutation, "m-read", "m-write", 1))); err != nil {
				t.Fatal(err)
			}
			ack := readUntil(t, wconn, "mutation_ack")
			if ack["mutationId"] != "m-write" {
				t.Fatalf("ack = %v", ack)
			}

			var n int
			if err := env.db.QueryRow(`SELECT COUNT(*) FROM mutation_log WHERE space_id = ?`, env.keySpace).Scan(&n); err != nil {
				t.Fatal(err)
			}
			if n != 1 {
				t.Fatalf("mutation_log rows = %d, want 1 (the read key's mutation must not be appended)", n)
			}
		})
	}
}

func TestAccessKeyRevokeClosesWebSocket(t *testing.T) {
	env := newKeyEnv(t, true)
	srv := httptest.NewServer(env.e)
	defer srv.Close()
	write, keyID := env.newKey("write")
	other, _ := env.newKey("write")

	conn, _, err := env.dial(srv, "token="+write)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer func() { _ = conn.Close() }()
	otherConn, _, err := env.dial(srv, "token="+other)
	if err != nil {
		t.Fatalf("dial other: %v", err)
	}
	defer func() { _ = otherConn.Close() }()
	readUntil(t, conn, "sync_state_changed")
	readUntil(t, otherConn, "sync_state_changed")

	env.expect("DELETE", "/api/v1/access-keys/"+keyID, env.login, "", http.StatusNoContent)

	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		_, _, err := conn.ReadMessage()
		if err == nil {
			continue
		}
		var ce *websocket.CloseError
		if !asCloseError(err, &ce) || ce.Code != websocket.ClosePolicyViolation || ce.Text != synchub.CloseReasonAccessKeyRevoked {
			t.Fatalf("close = %v, want 1008 %s", err, synchub.CloseReasonAccessKeyRevoked)
		}
		break
	}

	// The other key's socket stays open.
	if err := otherConn.WriteMessage(websocket.TextMessage, []byte(`{"type":"catch_up_request","sinceVersion":0}`)); err != nil {
		t.Fatal(err)
	}
	readUntil(t, otherConn, "catch_up_response")

	if _, resp, err := env.dial(srv, "token="+write); err == nil || resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked key redial = %v, %v", resp, err)
	}
}

func asCloseError(err error, target **websocket.CloseError) bool {
	ce, ok := err.(*websocket.CloseError)
	if ok {
		*target = ce
	}
	return ok
}
