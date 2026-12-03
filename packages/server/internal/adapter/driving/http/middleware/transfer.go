package middleware

import (
	"errors"
	"net/http"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// SnapshotTransferTimeout is how long a snapshot upload or download may take.
// The server's own ReadTimeout/WriteTimeout (15 s) suit every other request,
// but a multi-megabyte snapshot on a slow link takes longer: on 2026-12-03 a
// 1.8 MB YNAB import upload was cut off twice at exactly 15 s.
const SnapshotTransferTimeout = 10 * time.Minute

// LongTransfer moves the connection's read and write deadlines to d from now,
// for routes that move large bodies. Headers have already been read under
// the server's short timeouts, so a slow client still can't hold a
// connection open without sending a request.
func LongTransfer(d time.Duration) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			deadline := time.Now().Add(d)
			rc := http.NewResponseController(c.Response())
			for _, set := range []func(time.Time) error{rc.SetReadDeadline, rc.SetWriteDeadline} {
				if err := set(deadline); err != nil && !errors.Is(err, http.ErrNotSupported) {
					log.Warn().Err(err).Str("route", c.Path()).Msg("Could not extend transfer deadline")
				}
			}
			return next(c)
		}
	}
}
