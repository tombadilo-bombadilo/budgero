package handler

import (
	"errors"
	"html/template"
	"net/http"

	"budgero-server/internal/application/email"
	"budgero-server/internal/domain"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// Unsubscribe page for product update (new version) emails. No login; the
// random per-user token in the path is the credential.
//
// GET only shows the page and never writes, because mail scanners fetch every
// link in an email. The visitor confirms with a button (a POST). Mail apps
// that support RFC 8058 POST "List-Unsubscribe=One-Click" to the same URL
// straight from the List-Unsubscribe header, which also unsubscribes.

type emailUnsubscribePage struct {
	State string // confirm | done | resubscribed | gone
}

var emailUnsubscribeTpl = template.Must(template.New("unsubscribe").Parse(`<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Budgero</title>
<style>
:root { --bg:#fbf7eb; --card:#fffdf8; --ink:#141414; --muted:#64748b; --line:#9e9e9e; --accent:#111c34; --on-accent:#f8fafc; }
@media (prefers-color-scheme: dark) { :root { --bg:#10141d; --card:#161b26; --ink:#e8e6df; --muted:#94a3b8; --line:#475569; --accent:#e8e6df; --on-accent:#10141d; } }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 "IBM Plex Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
main { max-width:520px; margin:0 auto; padding:40px 16px; }
.card { background:var(--card); border:1px dashed var(--line); padding:28px 22px; }
.brand { font-size:11px; letter-spacing:2.2px; text-transform:uppercase; color:var(--muted); margin:0 0 18px; }
h1 { font-size:22px; line-height:1.3; margin:0 0 10px; }
p { margin:0 0 14px; }
.muted { color:var(--muted); font-size:13px; }
button { display:block; width:100%; font:inherit; font-weight:500; padding:12px 16px; margin:0 0 8px;
  border:1px solid var(--accent); background:transparent; color:var(--ink); cursor:pointer; }
button.primary { background:var(--accent); color:var(--on-accent); }
a { color:inherit; }
</style></head>
<body><main><div class="card">
<p class="brand">Budgero</p>
{{if eq .State "gone"}}
  <h1>This link doesn't work.</h1>
  <p>You can turn off emails about new versions in Budgero under Settings → Security &amp; Privacy,
  or write to <a href="mailto:hello@budgero.app">hello@budgero.app</a>.</p>
{{else if eq .State "confirm"}}
  <h1>Stop emails about new versions?</h1>
  <p>You'll still get emails about your account and subscription.</p>
  <form method="post"><button class="primary" type="submit" name="action" value="unsubscribe">Unsubscribe</button></form>
{{else if eq .State "done"}}
  <h1>You're unsubscribed.</h1>
  <p>We won't email you about new versions. You'll still get emails about your account and subscription.</p>
  <form method="post"><button type="submit" name="action" value="resubscribe">Changed your mind? Subscribe again</button></form>
{{else}}
  <h1>You're subscribed again.</h1>
  <p>We'll email you when a new version of Budgero comes out.</p>
{{end}}
<p class="muted"><a href="https://my.budgero.app">Open Budgero</a> · <a href="https://budgero.app/changelog">Changelog</a></p>
</div></main></body></html>`))

func (h *Handlers) renderEmailUnsubscribe(c echo.Context, status int, state string) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	c.Response().Header().Set("Referrer-Policy", "no-referrer")
	c.Response().Header().Set(echo.HeaderContentType, echo.MIMETextHTMLCharsetUTF8)
	c.Response().WriteHeader(status)
	return emailUnsubscribeTpl.Execute(c.Response(), &emailUnsubscribePage{State: state})
}

// unsubscribeUser resolves the token to a user (renders "gone" if unknown).
func (h *Handlers) unsubscribeUser(c echo.Context) (string, error) {
	store := h.emailAnswerStore()
	if store == nil {
		return "", echo.NewHTTPError(http.StatusNotFound)
	}
	userID, err := store.LookupUnsubscribe(c.Request().Context(), c.Param("token"))
	if err != nil {
		if errors.Is(err, email.ErrUnsubscribeNotFound) {
			return "", h.renderEmailUnsubscribe(c, http.StatusNotFound, "gone")
		}
		log.Error().Err(err).Msg("email unsubscribe: lookup failed")
		return "", echo.NewHTTPError(http.StatusInternalServerError)
	}
	return userID, nil
}

// GetEmailUnsubscribe shows the confirmation page (or the current state). It
// never writes.
func (h *Handlers) GetEmailUnsubscribe(c echo.Context) error {
	userID, err := h.unsubscribeUser(c)
	if userID == "" {
		return err
	}
	prefs, err := h.services.User.GetPreferences(c.Request().Context(), userID)
	if err != nil {
		return h.unsubscribeError(c, err)
	}
	if !prefs.ProductUpdateEmails {
		return h.renderEmailUnsubscribe(c, http.StatusOK, "done")
	}
	return h.renderEmailUnsubscribe(c, http.StatusOK, "confirm")
}

// PostEmailUnsubscribe turns product update emails off (the button, or an
// RFC 8058 one-click POST), or back on with action=resubscribe.
func (h *Handlers) PostEmailUnsubscribe(c echo.Context) error {
	userID, err := h.unsubscribeUser(c)
	if userID == "" {
		return err
	}
	on := c.FormValue("action") == "resubscribe"
	if _, err := h.services.User.UpdatePreferences(c.Request().Context(), userID,
		&domain.UserPreferencesPatch{ProductUpdateEmails: &on}); err != nil {
		return h.unsubscribeError(c, err)
	}
	log.Info().Str("user_id", userID).Bool("product_update_emails", on).
		Msg("email: product update preference changed from email link")
	if on {
		return h.renderEmailUnsubscribe(c, http.StatusOK, "resubscribed")
	}
	return h.renderEmailUnsubscribe(c, http.StatusOK, "done")
}

func (h *Handlers) unsubscribeError(c echo.Context, err error) error {
	if errors.Is(err, domain.ErrUserNotFound) {
		return h.renderEmailUnsubscribe(c, http.StatusNotFound, "gone")
	}
	log.Error().Err(err).Msg("email unsubscribe: preference update failed")
	return echo.NewHTTPError(http.StatusInternalServerError)
}
