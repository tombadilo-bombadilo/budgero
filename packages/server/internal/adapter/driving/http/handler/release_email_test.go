package handler_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"budgero-server/internal/adapter/driving/http/handler"
	"budgero-server/internal/adapter/driving/http/routes"
	"budgero-server/internal/application"
	"budgero-server/internal/application/email"
	"budgero-server/internal/changelog"
	"budgero-server/internal/config"
	"budgero-server/internal/domain"
	"budgero-server/internal/testkit"

	"github.com/labstack/echo/v4"
)

// lockedSender is a goroutine-safe fake transport (the broadcast runs in
// the background).
type lockedSender struct {
	mu   sync.Mutex
	msgs []email.Message
}

func (f *lockedSender) Send(_ context.Context, m email.Message) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.msgs = append(f.msgs, m)
	return nil
}

func (f *lockedSender) sent() []email.Message {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]email.Message(nil), f.msgs...)
}

type releaseFixture struct {
	db       *sql.DB
	services *application.Services
	cfg      *config.Config
	svc      *email.Service
	sender   *lockedSender
	e        *echo.Echo
	adminID  string
	version  string
}

// setupRelease seeds: an admin, a default user, an opted-in user with a
// preferences row, an opted-out user, a blocked user and a Clerk placeholder.
// Eligible: admin, plain, optedIn.
func setupRelease(t *testing.T, dryRun bool) (f *releaseFixture, users map[string]string) {
	t.Helper()
	sqlDB, queries, services, cfg := testkit.NewTestServices(t, false)
	cfg.Email.DryRun = dryRun
	cfg.Email.AppURL = "https://app.example.test"
	cfg.Email.ReplyTo = "hello@budgero.app"
	sender := &lockedSender{}
	svc, err := email.NewServiceWithSender(cfg, email.NewStore(sqlDB), sender)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	users = map[string]string{
		"admin":    testkit.SeedUser(t, queries, "admin@test.com"),
		"plain":    testkit.SeedUser(t, queries, "plain@example.com"),
		"optedIn":  testkit.SeedUser(t, queries, "optedin@example.com"),
		"optedOut": testkit.SeedUser(t, queries, "optedout@example.com"),
		"blocked":  testkit.SeedUser(t, queries, "blocked@example.com"),
		"clerk":    testkit.SeedUser(t, queries, "user_123@clerk.user"),
	}
	on, off := true, false
	if _, err := services.User.UpdatePreferences(ctx, users["optedIn"], &domain.UserPreferencesPatch{ProductUpdateEmails: &on}); err != nil {
		t.Fatal(err)
	}
	if _, err := services.User.UpdatePreferences(ctx, users["optedOut"], &domain.UserPreferencesPatch{ProductUpdateEmails: &off}); err != nil {
		t.Fatal(err)
	}
	if err := services.User.Block(ctx, users["blocked"], true); err != nil {
		t.Fatal(err)
	}

	h := handler.NewHandlers(services, nil, handler.Options{Config: cfg, Email: svc})
	e := echo.New()
	asAdmin := func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			c.Set("user_id", users["admin"])
			return next(c)
		}
	}
	e.GET("/api/v1/email/unsubscribe/:token", h.GetEmailUnsubscribe)
	e.POST("/api/v1/email/unsubscribe/:token", h.PostEmailUnsubscribe)
	e.GET("/admin/broadcast/release", h.GetReleaseBroadcastStatus, asAdmin)
	e.GET("/admin/broadcast/release/preview", h.GetReleaseBroadcastPreview, asAdmin)
	e.POST("/admin/broadcast/release/test", h.SendReleaseBroadcastTest, asAdmin)
	e.POST("/admin/broadcast/release", h.SendReleaseBroadcast, asAdmin)

	latest, ok := changelog.Latest()
	if !ok {
		t.Fatal("no changelog")
	}
	return &releaseFixture{db: sqlDB, services: services, cfg: cfg, svc: svc, sender: sender, e: e,
		adminID: users["admin"], version: latest.Version}, users
}

func doJSON(e *echo.Echo, method, target, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func countSent(t *testing.T, db *sql.DB, key string) int {
	t.Helper()
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sent_emails WHERE template = ?`, key).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func recipients(msgs []email.Message) []string {
	out := make([]string, 0, len(msgs))
	for _, m := range msgs {
		out = append(out, m.To)
	}
	return out
}

func TestReleaseBroadcast_EligibilityAndOncePerVersion(t *testing.T) {
	f, _ := setupRelease(t, false)
	ctx := context.Background()

	status, err := f.svc.GetReleaseBroadcastStatus(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	if status.Version != f.version || status.Eligible != 3 || status.AlreadySent != 0 || status.OptedOut != 1 {
		t.Fatalf("status = %+v", status)
	}

	run, err := f.svc.SendReleaseBroadcast(ctx, f.version, "")
	if err != nil {
		t.Fatal(err)
	}
	got := strings.Join(recipients(f.sender.sent()), ",")
	if run.Sent != 3 || run.Failed != 0 || got != "admin@test.com,plain@example.com,optedin@example.com" {
		t.Fatalf("run = %+v, recipients %s", run, got)
	}
	if n := countSent(t, f.db, email.ReleaseKey(f.version)); n != 3 {
		t.Fatalf("sent_emails rows = %d", n)
	}

	// Running again sends nothing: each user gets a version once.
	run, err = f.svc.SendReleaseBroadcast(ctx, strings.TrimPrefix(f.version, "v"), "")
	if err != nil {
		t.Fatal(err)
	}
	if run.Eligible != 0 || run.Sent != 0 || len(f.sender.sent()) != 3 {
		t.Fatalf("second run = %+v, total sent %d", run, len(f.sender.sent()))
	}
	status, _ = f.svc.GetReleaseBroadcastStatus(ctx, f.version)
	if status.Eligible != 0 || status.AlreadySent != 3 {
		t.Fatalf("status after send = %+v", status)
	}
}

func TestReleaseBroadcast_DryRunSendsAndRecordsNothing(t *testing.T) {
	f, _ := setupRelease(t, true)
	run, err := f.svc.SendReleaseBroadcast(context.Background(), f.version, "")
	if err != nil {
		t.Fatal(err)
	}
	if !run.DryRun || run.Sent != 3 {
		t.Fatalf("run = %+v", run)
	}
	if n := len(f.sender.sent()); n != 0 {
		t.Fatalf("dry run sent %d emails", n)
	}
	if n := countSent(t, f.db, email.ReleaseKey(f.version)); n != 0 {
		t.Fatalf("dry run recorded %d sends; the real run would skip them", n)
	}
}

var unsubscribeLinkRE = regexp.MustCompile(`href="(https://app\.example\.test/api/v1/email/unsubscribe/[A-Za-z0-9_-]+)"`)

func TestReleaseEmail_ContentAndHeaders(t *testing.T) {
	f, _ := setupRelease(t, false)
	if _, err := f.svc.SendReleaseBroadcast(context.Background(), f.version, ""); err != nil {
		t.Fatal(err)
	}
	entry, _ := changelog.Find(f.version)
	entryRef := &entry
	m := f.sender.sent()[0]
	number := strings.TrimPrefix(f.version, "v")
	if !strings.HasPrefix(m.Subject, "Budgero "+number+": ") || m.Subject != email.ReleaseSubject(entryRef) {
		t.Fatalf("subject = %q", m.Subject)
	}
	for _, want := range []string{"https://budgero.app/changelog", "See the full changelog", "Hi Test User,"} {
		if !strings.Contains(m.HTMLBody, want) {
			t.Errorf("body misses %q", want)
		}
	}
	for _, it := range entry.Items {
		if !strings.Contains(m.HTMLBody, htmlEscaped(it.Title)) {
			t.Errorf("body misses item %q", it.Title)
		}
	}
	for _, a := range entry.Acknowledgements {
		if !strings.Contains(m.HTMLBody, "@"+a.GithubUsername) {
			t.Errorf("body misses acknowledgement %q", a.GithubUsername)
		}
	}
	link := unsubscribeLinkRE.FindStringSubmatch(m.HTMLBody)
	if link == nil {
		t.Fatal("no unsubscribe link in body")
	}
	if got, want := m.Headers["List-Unsubscribe"], "<"+link[1]+">, <mailto:hello@budgero.app?subject=unsubscribe>"; got != want {
		t.Fatalf("List-Unsubscribe = %q, want %q", got, want)
	}
	if m.Headers["List-Unsubscribe-Post"] != "List-Unsubscribe=One-Click" {
		t.Fatalf("List-Unsubscribe-Post = %q", m.Headers["List-Unsubscribe-Post"])
	}
	// Each user has their own token.
	other := unsubscribeLinkRE.FindStringSubmatch(f.sender.sent()[1].HTMLBody)
	if len(other) < 2 || other[1] == link[1] {
		t.Fatal("recipients share an unsubscribe link")
	}
}

// htmlEscaped mirrors how html/template escapes & and apostrophes in text.
func htmlEscaped(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "&", "&amp;"), "'", "&#39;")
}

func TestEmailUnsubscribe_GetNeverWrites_PostUnsubscribes(t *testing.T) {
	f, users := setupRelease(t, false)
	ctx := context.Background()
	if _, err := f.svc.SendReleaseBroadcast(ctx, f.version, ""); err != nil {
		t.Fatal(err)
	}
	var link string
	for _, m := range f.sender.sent() {
		if m.To == "plain@example.com" {
			link = unsubscribeLinkRE.FindStringSubmatch(m.HTMLBody)[1]
		}
	}
	u, _ := url.Parse(link)
	optedOut := func() bool {
		prefs, err := f.services.User.GetPreferences(ctx, users["plain"])
		if err != nil {
			t.Fatal(err)
		}
		return !prefs.ProductUpdateEmails
	}

	rec := do(f.e, http.MethodGet, u.Path, nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Stop emails about new versions?") {
		t.Fatalf("GET: %d %s", rec.Code, rec.Body.String())
	}
	if optedOut() {
		t.Fatal("GET unsubscribed; a link scanner would opt users out")
	}

	rec = do(f.e, http.MethodPost, u.Path, url.Values{"action": {"unsubscribe"}})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "You're unsubscribed") || !optedOut() {
		t.Fatalf("POST: %d %s", rec.Code, rec.Body.String())
	}
	if again := do(f.e, http.MethodGet, u.Path, nil); !strings.Contains(again.Body.String(), "You're unsubscribed") {
		t.Fatalf("GET after unsubscribe: %s", again.Body.String())
	}

	rec = do(f.e, http.MethodPost, u.Path, url.Values{"action": {"resubscribe"}})
	if !strings.Contains(rec.Body.String(), "subscribed again") || optedOut() {
		t.Fatalf("resubscribe: %s", rec.Body.String())
	}

	// RFC 8058: the mail app POSTs this body from the List-Unsubscribe header.
	rec = do(f.e, http.MethodPost, u.Path, url.Values{"List-Unsubscribe": {"One-Click"}})
	if rec.Code != http.StatusOK || !optedOut() {
		t.Fatalf("one-click POST: %d", rec.Code)
	}
	// Other preferences keep the defaults (the row is new for this user).
	prefs, _ := f.services.User.GetPreferences(ctx, users["plain"])
	def := domain.DefaultUserPreferences(users["plain"])
	def.ProductUpdateEmails = false
	if *prefs != *def {
		t.Fatalf("prefs = %+v, want %+v", prefs, def)
	}

	// An opted-out user is skipped by the next version's broadcast.
	cands, err := email.NewStore(f.db).ReleaseBroadcastCandidates(ctx, email.ReleaseKey("v99.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range cands {
		if c.UserID == users["plain"] {
			t.Fatal("unsubscribed user is still a candidate")
		}
	}

	for _, method := range []string{http.MethodGet, http.MethodPost} {
		if rec := do(f.e, method, "/api/v1/email/unsubscribe/nope", nil); rec.Code != http.StatusNotFound ||
			!strings.Contains(rec.Body.String(), "doesn't work") {
			t.Fatalf("%s unknown token: %d", method, rec.Code)
		}
	}
}

func TestReleaseBroadcastHandlers(t *testing.T) {
	f, _ := setupRelease(t, false)

	for _, target := range []string{"/admin/broadcast/release?version=v0.0.1", "/admin/broadcast/release/preview?version=0.0.1"} {
		if rec := doJSON(f.e, http.MethodGet, target, ""); rec.Code != http.StatusNotFound {
			t.Fatalf("GET %s = %d, want 404", target, rec.Code)
		}
	}
	for _, target := range []string{"/admin/broadcast/release/test", "/admin/broadcast/release"} {
		if rec := doJSON(f.e, http.MethodPost, target, `{"version":"v0.0.1"}`); rec.Code != http.StatusNotFound {
			t.Fatalf("POST %s unknown version = %d, want 404", target, rec.Code)
		}
	}
	if rec := doJSON(f.e, http.MethodPost, "/admin/broadcast/release", `{}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("send without version = %d, want 400", rec.Code)
	}

	rec := doJSON(f.e, http.MethodGet, "/admin/broadcast/release/preview", "")
	var preview map[string]string
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &preview) != nil ||
		preview["version"] != f.version || !strings.Contains(preview["html"], "See the full changelog") {
		t.Fatalf("preview: %d %s", rec.Code, rec.Body.String())
	}

	// Test send goes to the admin only and records nothing.
	rec = doJSON(f.e, http.MethodPost, "/admin/broadcast/release/test", `{"version":"`+f.version+`","subject":"Custom subject"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("test send: %d %s", rec.Code, rec.Body.String())
	}
	if msgs := f.sender.sent(); len(msgs) != 1 || msgs[0].To != "admin@test.com" || msgs[0].Subject != "Custom subject" {
		t.Fatalf("test send went to %v", recipients(msgs))
	}
	if n := countSent(t, f.db, email.ReleaseKey(f.version)); n != 0 {
		t.Fatalf("test send recorded %d sends", n)
	}

	// The real send runs in the background; poll the status.
	rec = doJSON(f.e, http.MethodPost, "/admin/broadcast/release", `{"version":"`+f.version+`"}`)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("send: %d %s", rec.Code, rec.Body.String())
	}
	var status email.ReleaseBroadcastStatus
	deadline := time.Now().Add(10 * time.Second)
	for {
		rec = doJSON(f.e, http.MethodGet, "/admin/broadcast/release?version="+f.version, "")
		if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
			t.Fatal(err)
		}
		if status.Run != nil && !status.Run.Running {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("broadcast did not finish: %+v", status.Run)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if status.Run.Sent != 3 || status.AlreadySent != 3 || status.Eligible != 0 || len(f.sender.sent()) != 4 {
		t.Fatalf("after send: %+v run %+v", status, status.Run)
	}
}

func TestReleaseBroadcastRoutes_AdminAndCloudOnly(t *testing.T) {
	_, _, services, cfg := testkit.NewTestServices(t, false)
	e := echo.New()
	h := handler.NewHandlers(services, nil, handler.Options{Config: cfg})
	routes.SetupRoutes(e, h, services, routes.Options{SelfHost: false, Config: cfg})
	admin := []struct{ method, path string }{
		{http.MethodGet, "/api/v1/admin/broadcast/release"},
		{http.MethodGet, "/api/v1/admin/broadcast/release/preview"},
		{http.MethodPost, "/api/v1/admin/broadcast/release/test"},
		{http.MethodPost, "/api/v1/admin/broadcast/release"},
	}
	for _, r := range admin {
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, httptest.NewRequest(r.method, r.path, http.NoBody))
		if rec.Code != http.StatusUnauthorized && rec.Code != http.StatusForbidden {
			t.Errorf("%s %s without a token = %d, want 401/403", r.method, r.path, rec.Code)
		}
	}

	_, _, shServices, shCfg := testkit.NewTestServices(t, true)
	she := echo.New()
	shh := handler.NewHandlers(shServices, nil, handler.Options{SelfHost: true, Config: shCfg})
	routes.SetupRoutes(she, shh, shServices, routes.Options{SelfHost: true, Config: shCfg})
	all := append([]struct{ method, path string }{
		{http.MethodGet, "/api/v1/email/unsubscribe/:token"},
		{http.MethodPost, "/api/v1/email/unsubscribe/:token"},
	}, admin...)
	for _, r := range all {
		for _, route := range she.Routes() {
			if route.Method == r.method && route.Path == r.path {
				t.Errorf("%s %s must not exist in self-host mode", r.method, r.path)
			}
		}
	}
}
