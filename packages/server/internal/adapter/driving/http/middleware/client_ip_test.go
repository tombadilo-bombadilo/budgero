package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
)

func TestClientIP(t *testing.T) {
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/", http.NoBody)
	req.RemoteAddr = "172.68.1.1:443"
	req.Header.Set("CF-Connecting-IP", "203.0.113.7")
	c := e.NewContext(req, httptest.NewRecorder())

	if got := ClientIP(c, true); got != "203.0.113.7" {
		t.Fatalf("behind Cloudflare: got %q, want the CF-Connecting-IP client", got)
	}
	if got := ClientIP(c, false); got != "172.68.1.1" {
		t.Fatalf("self-host: got %q, want RealIP (header must not be trusted)", got)
	}
	req.Header.Set("CF-Connecting-IP", "not-an-ip")
	if got := ClientIP(c, true); got != "172.68.1.1" {
		t.Fatalf("bad header: got %q, want RealIP fallback", got)
	}
}
