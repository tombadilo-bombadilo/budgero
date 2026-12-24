package handler_test

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"

	"budgero-server/internal/adapter/driving/http/handler"
	"budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/application/email"
	"budgero-server/internal/testkit"

	"github.com/labstack/echo/v4"
)

type fakeSender struct{ msgs []email.Message }

func (f *fakeSender) Send(_ context.Context, m email.Message) error {
	f.msgs = append(f.msgs, m)
	return nil
}

var answerLinkRE = regexp.MustCompile(`href="([^"]*/api/v1/email/answer/[^"]+)"`)

// setupEmailAnswer sends a real day-2 email through the service (fake
// transport) and returns the echo server plus the reason links in the email.
func setupEmailAnswer(t *testing.T) (e *echo.Echo, db *sql.DB, userID string, links []string) {
	t.Helper()
	sqlDB, queries, services, cfg := testkit.NewTestServices(t, false)
	sender := &fakeSender{}
	svc, err := email.NewServiceWithSender(cfg, email.NewStore(sqlDB), sender)
	if err != nil {
		t.Fatal(err)
	}
	userID = testkit.SeedUser(t, queries, "answer@example.com")
	if err := svc.SendOnce(context.Background(), userID, "answer@example.com", "Ada", email.TemplateDay2Feedback); err != nil {
		t.Fatal(err)
	}
	if len(sender.msgs) != 1 {
		t.Fatalf("sent %d emails, want 1", len(sender.msgs))
	}
	for _, m := range answerLinkRE.FindAllStringSubmatch(sender.msgs[0].HTMLBody, -1) {
		links = append(links, strings.ReplaceAll(m[1], "&amp;", "&"))
	}
	if len(links) != len(email.ReasonsFor(email.TemplateDay2Feedback)) {
		t.Fatalf("found %d answer links, want %d", len(links), len(email.ReasonsFor(email.TemplateDay2Feedback)))
	}
	h := handler.NewHandlers(services, nil, handler.Options{Config: cfg, Email: svc})
	e = echo.New()
	e.Use(middleware.SecurityHeaders(cfg)) // as in production: the page must work under the real headers
	e.GET("/api/v1/email/answer/:token", h.GetEmailAnswer)
	e.POST("/api/v1/email/answer/:token", h.PostEmailAnswer)
	db = sqlDB
	return e, db, userID, links
}

func do(e *echo.Echo, method, target string, form url.Values) *httptest.ResponseRecorder {
	var req *http.Request
	if form != nil {
		req = httptest.NewRequest(method, target, strings.NewReader(form.Encode()))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationForm)
	} else {
		req = httptest.NewRequest(method, target, http.NoBody)
	}
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func answerRow(t *testing.T, db *sql.DB, userID string) (reason, note sql.NullString) {
	t.Helper()
	if err := db.QueryRow(`SELECT reason, note FROM email_answers WHERE user_id = ?`, userID).Scan(&reason, &note); err != nil {
		t.Fatal(err)
	}
	return
}

func TestEmailAnswer_GetNeverWrites_PostRecords(t *testing.T) {
	e, db, userID, links := setupEmailAnswer(t)
	u, _ := url.Parse(links[1]) // too_much_setup
	path := u.Path

	rec := do(e, http.MethodGet, u.RequestURI(), nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `name="r" value="too_much_setup"`) {
		t.Fatalf("GET: %d %s", rec.Code, rec.Body.String())
	}
	if r, _ := answerRow(t, db, userID); r.Valid {
		t.Fatalf("GET recorded %q; a link scanner would vote", r.String)
	}

	rec = do(e, http.MethodPost, path, url.Values{"r": {"too_much_setup"}})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Too much setup") || !strings.Contains(rec.Body.String(), `name="note"`) {
		t.Fatalf("POST reason: %d %s", rec.Code, rec.Body.String())
	}
	if r, _ := answerRow(t, db, userID); r.String != "too_much_setup" {
		t.Fatalf("reason = %q", r.String)
	}

	rec = do(e, http.MethodPost, path, url.Values{"note": {"  importing from my bank took forever  "}})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "this really helps") {
		t.Fatalf("POST note: %d %s", rec.Code, rec.Body.String())
	}
	r, n := answerRow(t, db, userID)
	if r.String != "too_much_setup" || n.String != "importing from my bank took forever" {
		t.Fatalf("row = %q / %q", r.String, n.String)
	}

	// Tapping another reason changes the answer and keeps the note.
	do(e, http.MethodPost, path, url.Values{"r": {"going_well"}})
	if r, n := answerRow(t, db, userID); r.String != "going_well" || n.String == "" {
		t.Fatalf("after change: %q / %q", r.String, n.String)
	}
	// Re-opening the email link shows the saved answer, not a re-confirm.
	if rec := do(e, http.MethodGet, path, nil); !strings.Contains(rec.Body.String(), "Thanks, got it") {
		t.Fatalf("GET after answer: %s", rec.Body.String())
	}
}

func TestEmailAnswer_BadInput(t *testing.T) {
	e, db, userID, links := setupEmailAnswer(t)
	path, _ := url.Parse(links[0])

	if rec := do(e, http.MethodPost, path.Path, url.Values{"r": {"too_expensive"}}); rec.Code != http.StatusBadRequest {
		t.Fatalf("reason from another template: %d", rec.Code)
	}
	if rec := do(e, http.MethodGet, "/api/v1/email/answer/nope?r=going_well", nil); rec.Code != http.StatusNotFound ||
		!strings.Contains(rec.Body.String(), "expired") {
		t.Fatalf("unknown token: %d", rec.Code)
	}
	if rec := do(e, http.MethodGet, path.Path+"?r=bogus", nil); !strings.Contains(rec.Body.String(), "What fits best?") {
		t.Fatalf("unknown reason should show the picker: %s", rec.Body.String())
	}

	if _, err := db.Exec(`UPDATE email_answers SET created_at = ? WHERE user_id = ?`,
		time.Now().Add(-email.AnswerTTL-time.Hour).UTC(), userID); err != nil {
		t.Fatal(err)
	}
	if rec := do(e, http.MethodPost, path.Path, url.Values{"r": {"going_well"}}); rec.Code != http.StatusNotFound {
		t.Fatalf("expired token: %d", rec.Code)
	}
}

var inlineScriptRE = regexp.MustCompile(`(?s)<script>(.*?)</script>`)

// The app-wide policy blocks inline scripts, which once left every visitor on
// "Saving your answer…" with nothing saved.
func TestEmailAnswer_ConfirmPageCanSubmit(t *testing.T) {
	e, _, _, links := setupEmailAnswer(t)
	u, _ := url.Parse(links[0])
	rec := do(e, http.MethodGet, u.RequestURI(), nil)
	body := rec.Body.String()

	scripts := inlineScriptRE.FindAllStringSubmatch(body, -1)
	if len(scripts) != 1 {
		t.Fatalf("found %d inline scripts, want 1: %s", len(scripts), body)
	}
	sum := sha256.Sum256([]byte(scripts[0][1]))
	want := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	policies := rec.Header().Values("Content-Security-Policy")
	if len(policies) != 1 || !strings.Contains(policies[0], want) {
		t.Errorf("policy does not allow the page's script %s: %q", want, policies)
	}
	if strings.Contains(policies[0], "script-src 'unsafe-inline'") || !strings.Contains(policies[0], "form-action 'self'") {
		t.Errorf("unexpected policy %q", policies[0])
	}
	if strings.Contains(body, "<noscript>") || !strings.Contains(body, `type="submit">Confirm</button>`) {
		t.Errorf("the Confirm button must be visible without the script: %s", body)
	}
}
