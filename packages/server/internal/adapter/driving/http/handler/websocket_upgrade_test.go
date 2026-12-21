package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gorilla/websocket"
	"github.com/labstack/echo/v4"

	"budgero-server/internal/port/driven/external"
)

func TestWSUpgradeFailure(t *testing.T) {
	handshake := func(h http.Header) *http.Request {
		r := httptest.NewRequest(http.MethodGet, "http://app.test/ws", http.NoBody)
		for k, v := range h {
			r.Header[k] = v
		}
		return r
	}
	valid := func() http.Header {
		h := http.Header{}
		h.Set("Connection", "Upgrade")
		h.Set("Upgrade", "websocket")
		h.Set("Sec-WebSocket-Version", "13")
		h.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
		return h
	}
	badKey, foreign := valid(), valid()
	badKey.Set("Sec-WebSocket-Key", "short")
	foreign.Set("Origin", "https://elsewhere.test")

	tests := []struct {
		name       string
		header     http.Header
		wantStatus int // 0: a server error
		want       external.WSOutcome
	}{
		{"plain request", http.Header{}, http.StatusBadRequest, external.WSOutcomeError},
		{"bad key", badKey, http.StatusBadRequest, external.WSOutcomeError},
		{"foreign origin", foreign, http.StatusForbidden, external.WSOutcomeForbidden},
		// The recorder can't be hijacked: our side failed, not the client's.
		{"server can't hijack", valid(), 0, external.WSOutcomeError},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := echo.New().NewContext(handshake(tt.header), httptest.NewRecorder())
			_, err := (&websocket.Upgrader{}).Upgrade(c.Response(), c.Request(), nil)
			if err == nil {
				t.Fatal("upgrade succeeded")
			}
			outcome, refused := wsUpgradeFailure(err, c.Response().Status)
			if outcome != tt.want {
				t.Errorf("outcome = %q, want %q", outcome, tt.want)
			}
			status := 0
			if refused != nil {
				status = refused.Code
			}
			if status != tt.wantStatus {
				t.Errorf("status = %d, want %d", status, tt.wantStatus)
			}
		})
	}
}
