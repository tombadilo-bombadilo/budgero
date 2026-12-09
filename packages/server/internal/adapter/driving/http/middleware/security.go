package middleware

import (
	"regexp"
	"strings"

	"budgero-server/internal/config"

	"github.com/labstack/echo/v4"
)

// Hosts the browser talks to directly, by feature. Everything else the app
// needs comes from our own origin ('self'): the API, the sync WebSocket, the
// Enable Banking relay (a WebSocket to our server), exchange rates, the update
// check, the pdf.js / DuckDB / SQLite / ONNX workers and WASM.
var (
	// Cloud only.
	cspCloudflareTurnstile = "https://challenges.cloudflare.com" // Clerk bot protection
	cspClerkProtect        = "https://*.protect.clerk.com"       // Clerk abuse and fraud protection
	cspClerkImages         = "https://img.clerk.com"             // Clerk avatars and logos
	cspPostHogProxy        = "https://s.budgero.app"             // PostHog ingest (reverse proxy); loads no scripts
	cspUmami               = "https://budgero.app"               // signup funnel events (budgero.app/stats), release-email preview logo
	cspQuackback           = "https://feedback.budgero.app"      // feedback widget: SDK, its iframe and its ping
	cspCreem               = []string{"https://creem.io", "https://www.creem.io"}

	// Both editions: hosts of features that call third parties from the
	// browser. Only listed explicitly with CSP_CONNECT_STRICT, which drops the
	// open https: source (see BuildCSP).
	cspFeatureHosts = []string{
		"https://api.ynab.com",              // YNAB import
		"https://beta-bridge.simplefin.org", // SimpleFIN bank sync (claim + accounts)
		"https://bridge.simplefin.org",      // SimpleFIN bank sync (production bridge)
		"https://huggingface.co",            // voice input model files (Whisper weights, tokenizer, configs)
		"https://*.hf.co",                   // ...and their download redirects (e.g. us.aws.cdn.hf.co)
	}
	cspBankLogos = "https://enablebanking.com" // Enable Banking bank logos

	// Local LLM servers (Ollama, LM Studio, llama.cpp) on this machine. Plain
	// http is only usable for loopback anyway: on an https page the browser
	// blocks other http URLs as mixed content. (CSP has no syntax for IPv6
	// literals, so [::1] cannot be listed.)
	cspLoopback = []string{
		"http://localhost:*", "http://127.0.0.1:*",
		"ws://localhost:*", "ws://127.0.0.1:*",
	}
)

// CSPOptions decides the Content-Security-Policy for one deployment.
type CSPOptions struct {
	// SelfHost drops every cloud-only third party (Clerk, PostHog, Umami,
	// Quackback, Creem).
	SelfHost bool
	// ClerkFrontendAPI is the Clerk Frontend API host of the cloud build's
	// publishable key (cloud only).
	ClerkFrontendAPI string
	// ConnectSrc adds sources to connect-src (e.g. an AI server on the LAN).
	ConnectSrc []string
	// ConnectStrict replaces the open "https:" + loopback sources with the
	// hosts Budgero's own features need; ConnectSrc lists the rest.
	ConnectStrict bool
}

// CSPOptionsFromConfig maps server config to CSP options.
func CSPOptionsFromConfig(cfg *config.Config) CSPOptions {
	return CSPOptions{
		SelfHost:         cfg.Auth.SelfHostable,
		ClerkFrontendAPI: cfg.Server.CSPClerkFrontendAPI,
		ConnectSrc:       cfg.Server.CSPConnectSrcList(),
		ConnectStrict:    cfg.Server.CSPConnectStrict,
	}
}

// CSP sources cannot name IPv6 literals, so those hosts are never reflected.
var cspHostPattern = regexp.MustCompile(`^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$`)

// BuildCSP returns the policy. host is the request's Host header: its ws/wss
// origin is listed next to 'self' for browsers whose 'self' does not cover
// WebSockets (Safari before 2022); an invalid host is ignored.
func BuildCSP(o CSPOptions, host string) string {
	var clerk []string
	if !o.SelfHost && o.ClerkFrontendAPI != "" {
		clerk = []string{"https://" + o.ClerkFrontendAPI}
	}

	self := []string{"'self'"}
	if cspHostPattern.MatchString(host) {
		self = append(self, "wss://"+host)
		if hostIsLoopback(host) {
			self = append(self, "ws://"+host)
		}
	}

	script := []string{"'self'", "'wasm-unsafe-eval'"}
	img := []string{"'self'", "data:", "blob:", cspBankLogos}
	frame := []string{}
	connect := append([]string{}, self...)
	if !o.SelfHost {
		script = append(script, clerk...)
		script = append(script, cspCloudflareTurnstile, cspClerkProtect, cspQuackback)
		img = append(img, cspClerkImages, cspUmami)
		frame = append(frame, cspCloudflareTurnstile, cspClerkProtect, cspQuackback)
		frame = append(frame, cspCreem...)
		connect = append(connect, clerk...)
		connect = append(connect, cspClerkProtect+":*", cspPostHogProxy, cspUmami, cspQuackback)
	}
	if o.ConnectStrict {
		connect = append(connect, cspFeatureHosts...)
	} else {
		// User-configured endpoints (AI provider URL, SimpleFIN servers) can
		// be any https host, and the server cannot know them: it never sees
		// the user's settings. Plain http/ws only for loopback.
		connect = append(connect, "https:")
		connect = append(connect, cspLoopback...)
	}
	connect = append(connect, o.ConnectSrc...)
	if len(frame) == 0 {
		frame = []string{"'none'"}
	}

	return strings.Join([]string{
		"default-src 'self'",
		"base-uri 'self'",
		"object-src 'none'",
		"frame-ancestors 'none'",
		"form-action 'self'",
		// No 'unsafe-inline' (index.html has no inline scripts) and no
		// 'unsafe-eval'. 'wasm-unsafe-eval' compiles WebAssembly (SQLite,
		// DuckDB, the ONNX runtime, libcurl), all served from our origin.
		"script-src " + strings.Join(script, " "),
		// Inline styles stay: index.html's preload style block, sonner's
		// injected style element and Clerk's CSS-in-JS (Clerk requires it).
		"style-src 'self' 'unsafe-inline'",
		"font-src 'self' data:",
		"img-src " + strings.Join(img, " "),
		"media-src 'self' blob:",
		"connect-src " + strings.Join(connect, " "),
		// blob: for the OPFS writer worker the runtime creates from a string
		// and for Clerk's workers.
		"worker-src 'self' blob:",
		"frame-src " + strings.Join(frame, " "),
	}, "; ")
}

func hostIsLoopback(host string) bool {
	h, _, _ := strings.Cut(host, ":")
	return h == "localhost" || h == "127.0.0.1"
}

// SecurityHeaders returns a middleware that sets common security headers
// across all responses (API and static), including worker scripts, which
// carry their own policy.
func SecurityHeaders(cfg *config.Config) echo.MiddlewareFunc {
	appURL := cfg.Server.AppURL
	opts := CSPOptionsFromConfig(cfg)

	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			h := c.Response().Header()

			csp := BuildCSP(opts, c.Request().Host)
			h.Set("Content-Security-Policy", csp)
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("X-Frame-Options", "DENY")

			// Recommended hardening header for process isolation
			h.Set("Origin-Agent-Cluster", "?1")
			// Default CORP to same-origin for our assets
			h.Set("Cross-Origin-Resource-Policy", "same-origin")

			// Set HSTS only when serving over HTTPS (or APP_URL indicates https)
			// Many deployments are behind a reverse proxy; prefer X-Forwarded-Proto
			xfProto := c.Request().Header.Get("X-Forwarded-Proto")
			isHTTPS := strings.EqualFold(xfProto, "https") || strings.HasPrefix(strings.ToLower(appURL), "https://") || c.IsTLS()
			if isHTTPS {
				// 2 years, include subdomains, allow preload
				h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload")
			}

			return next(c)
		}
	}
}
