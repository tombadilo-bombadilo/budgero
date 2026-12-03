package middleware_test

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	appmw "budgero-server/internal/adapter/driving/http/middleware"

	"github.com/labstack/echo/v4"
)

// slowServer serves POST /slow (with mw, if any) behind the given server
// read timeout and reports how many body bytes the handler read.
func slowServer(t *testing.T, readTimeout time.Duration, mw ...echo.MiddlewareFunc) (addr string, got chan int) {
	t.Helper()
	got = make(chan int, 1)
	e := echo.New()
	e.POST("/slow", func(c echo.Context) error {
		b, err := io.ReadAll(c.Request().Body)
		got <- len(b)
		if err != nil {
			return c.NoContent(http.StatusBadRequest)
		}
		return c.NoContent(http.StatusOK)
	}, mw...)
	srv := httptest.NewUnstartedServer(e)
	srv.Config.ReadTimeout = readTimeout
	srv.Config.WriteTimeout = readTimeout
	srv.Start()
	t.Cleanup(srv.Close)
	return strings.TrimPrefix(srv.URL, "http://"), got
}

// sendSlowly writes a 3-chunk body with pauses, so the whole body takes
// longer than the server's read timeout.
func sendSlowly(t *testing.T, addr string, pause time.Duration) {
	t.Helper()
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	_, _ = io.WriteString(conn, "POST /slow HTTP/1.1\r\nHost: x\r\nContent-Length: 9\r\n\r\n")
	for i := 0; i < 3; i++ {
		time.Sleep(pause)
		_, _ = io.WriteString(conn, "abc")
	}
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, _ = io.ReadAll(conn)
}

func TestLongTransfer_LetsASlowBodyFinish(t *testing.T) {
	addr, got := slowServer(t, 150*time.Millisecond, appmw.LongTransfer(5*time.Second))
	sendSlowly(t, addr, 100*time.Millisecond)
	if n := <-got; n != 9 {
		t.Fatalf("handler read %d bytes, want 9", n)
	}
}

func TestWithoutLongTransfer_ASlowBodyIsCutOff(t *testing.T) {
	addr, got := slowServer(t, 150*time.Millisecond)
	sendSlowly(t, addr, 100*time.Millisecond)
	if n := <-got; n == 9 {
		t.Fatal("slow body was read in full without LongTransfer; the test no longer shows the cut-off")
	}
}
