package middleware_test

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/config"

	"github.com/labstack/echo/v4"
)

const (
	wantCloudCSP = "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; " +
		"script-src 'self' 'wasm-unsafe-eval' https://clerk.budgero.app https://challenges.cloudflare.com https://*.protect.clerk.com https://feedback.budgero.app; " +
		"style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
		"img-src 'self' data: blob: https://enablebanking.com https://img.clerk.com https://budgero.app; " +
		"media-src 'self' blob:; " +
		"connect-src 'self' wss://my.budgero.app https://clerk.budgero.app https://*.protect.clerk.com:* https://s.budgero.app https://budgero.app https://feedback.budgero.app " +
		"https: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; " +
		"worker-src 'self' blob:; " +
		"frame-src https://challenges.cloudflare.com https://*.protect.clerk.com https://feedback.budgero.app https://creem.io https://www.creem.io"

	wantSelfHostCSP = "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; " +
		"script-src 'self' 'wasm-unsafe-eval'; " +
		"style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
		"img-src 'self' data: blob: https://enablebanking.com; " +
		"media-src 'self' blob:; " +
		"connect-src 'self' wss://budget.example.com " +
		"https: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; " +
		"worker-src 'self' blob:; " +
		"frame-src 'none'"

	feature = "https://api.ynab.com https://beta-bridge.simplefin.org https://bridge.simplefin.org " +
		"https://huggingface.co https://*.hf.co"
)

func serveCSP(t *testing.T, cfg *config.Config, host string) string {
	t.Helper()
	e := echo.New()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/", http.NoBody)
	req.Host = host
	c := e.NewContext(req, rec)
	h := middleware.SecurityHeaders(cfg)(func(c echo.Context) error { return nil })
	if err := h(c); err != nil {
		t.Fatal(err)
	}
	return rec.Header().Get("Content-Security-Policy")
}

func cfgFor(selfHost bool, connectSrc string) *config.Config {
	cfg := &config.Config{}
	cfg.Auth.SelfHostable = selfHost
	cfg.Server.CSPClerkFrontendAPI = "clerk.budgero.app"
	cfg.Server.CSPConnectSrc = connectSrc
	return cfg
}

func strict(cfg *config.Config) *config.Config {
	cfg.Server.CSPConnectStrict = true
	return cfg
}

const openConnect = "https: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*"

func TestSecurityHeaders_ExactPolicy(t *testing.T) {
	tests := []struct {
		name string
		cfg  *config.Config
		host string
		want string
	}{
		{"cloud", cfgFor(false, ""), "my.budgero.app", wantCloudCSP},
		{"self-host", cfgFor(true, ""), "budget.example.com", wantSelfHostCSP},
		{
			"self-host on localhost also allows ws to itself",
			cfgFor(true, ""), "localhost:3001",
			strings.Replace(wantSelfHostCSP, "wss://budget.example.com", "wss://localhost:3001 ws://localhost:3001", 1),
		},
		{
			"self-host with an extra LAN source",
			cfgFor(true, "http://192.168.1.50:11434, https://llm.example.com"), "budget.example.com",
			strings.Replace(wantSelfHostCSP, openConnect,
				openConnect+" http://192.168.1.50:11434 https://llm.example.com", 1),
		},
		{
			"self-host, strict connect-src",
			strict(cfgFor(true, "http://192.168.1.50:11434")), "budget.example.com",
			strings.Replace(wantSelfHostCSP, openConnect, feature+" http://192.168.1.50:11434", 1),
		},
		{
			"cloud, strict connect-src",
			strict(cfgFor(false, "")), "my.budgero.app",
			strings.Replace(wantCloudCSP, openConnect, feature, 1),
		},
		{
			"a host that is not a host name is not reflected",
			cfgFor(true, ""), "evil.com; script-src *",
			strings.Replace(wantSelfHostCSP, " wss://budget.example.com", "", 1),
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := serveCSP(t, tt.cfg, tt.host); got != tt.want {
				t.Errorf("CSP mismatch\n got: %s\nwant: %s", got, tt.want)
			}
		})
	}
}

func directives(csp string) map[string][]string {
	out := map[string][]string{}
	for _, d := range strings.Split(csp, ";") {
		f := strings.Fields(d)
		if len(f) > 0 {
			out[f[0]] = f[1:]
		}
	}
	return out
}

// The CSP is the second line of defense against XSS (which could read the
// encryption keys): no inline scripts, no eval, no public CDNs, and self-host
// loads nothing from third parties.
func TestSecurityHeaders_Invariants(t *testing.T) {
	for _, selfHost := range []bool{false, true} {
		d := directives(serveCSP(t, cfgFor(selfHost, ""), "x.example"))
		for _, banned := range []string{"'unsafe-inline'", "'unsafe-eval'", "https:", "http:", "*", "data:", "blob:"} {
			if slices.Contains(d["script-src"], banned) {
				t.Errorf("selfHost=%v: script-src contains %s", selfHost, banned)
			}
		}
		for _, name := range []string{"script-src", "connect-src", "img-src", "frame-src"} {
			for _, src := range d[name] {
				if strings.Contains(src, "jsdelivr") || strings.Contains(src, "posthog.com") {
					t.Errorf("selfHost=%v: %s contains %s", selfHost, name, src)
				}
			}
		}
		for _, banned := range []string{"http:", "ws:", "wss:"} {
			if slices.Contains(d["connect-src"], banned) {
				t.Errorf("selfHost=%v: connect-src allows any %s host", selfHost, banned)
			}
		}
		if slices.Contains(d["img-src"], "https:") {
			t.Errorf("selfHost=%v: img-src allows any https host", selfHost)
		}
	}
	self := serveCSP(t, cfgFor(true, ""), "x.example")
	for _, third := range []string{"clerk", "posthog", "s.budgero.app", "feedback.budgero.app", "creem", "cloudflare", "https://budgero.app"} {
		if strings.Contains(self, third) {
			t.Errorf("self-host CSP mentions %s", third)
		}
	}
}

func TestConfig_CSPValidation(t *testing.T) {
	for _, tc := range []struct {
		src string
		ok  bool
	}{
		{"https://api.openai.com", true},
		{"http://192.168.1.50:11434 https://*.example.com", true},
		{"http://192.168.1.50:8080,https://x.example/v1/", true},
		{"http://[fd00::1]:8080", false}, // CSP has no IPv6 literal syntax
		{"https:", false},
		{"*", false},
		{"https://x.example; script-src *", false},
		{"'unsafe-eval'", false},
	} {
		cfg := cfgFor(true, tc.src)
		err := cfg.Validate()
		if (err == nil) != tc.ok {
			t.Errorf("CSP_CONNECT_SRC=%q: err=%v, want ok=%v", tc.src, err, tc.ok)
		}
	}
	cfg := cfgFor(false, "")
	cfg.Auth.ClerkSecretKey = "sk_test"
	cfg.Server.CSPClerkFrontendAPI = "evil.com https:"
	if cfg.Validate() == nil {
		t.Error("CSP_CLERK_FRONTEND_API with a space should be rejected")
	}
}
