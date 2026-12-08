package middleware

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strings"

	"budgero-server/internal/config"
	"budgero-server/internal/domain"

	"github.com/labstack/echo/v4"
	"github.com/rs/zerolog/log"
)

// Context keys set for requests authenticated with an access key.
const (
	ctxAccessKey = "access_key"
)

// Access key failure limits.
const (
	// AccessKeyFailuresPerMinute caps failed key lookups per IP.
	AccessKeyFailuresPerMinute = 20
	// PairingFetchesPerMinute caps pairing fetches per IP.
	PairingFetchesPerMinute = 10
)

// ErrorInvalidAccessKey is the error body for an unknown or revoked key.
const ErrorInvalidAccessKey = "invalid_access_key"

// AccessKeyAuthenticator resolves an access key string.
type AccessKeyAuthenticator interface {
	Authenticate(ctx context.Context, key string) (*domain.AccessKey, error)
}

// AccessKeyFromContext returns the access key a request authenticated with,
// or nil for a normal login.
func AccessKeyFromContext(c echo.Context) *domain.AccessKey {
	k, _ := c.Get(ctxAccessKey).(*domain.AccessKey)
	return k
}

// IsAccessKey reports whether a bearer credential is an access key.
func IsAccessKey(token string) bool { return strings.HasPrefix(token, domain.AccessKeyPrefix) }

// AccessKeyAuth checks access keys for HTTP requests and WebSocket upgrades.
// One instance is shared by every route group so failure limits are global.
type AccessKeyAuth struct {
	keys             AccessKeyAuthenticator
	failures         *IPLimiter
	behindCloudflare bool
}

// NewAccessKeyAuth creates the shared access key checker.
//
// behindCloudflare: the server only receives traffic through Cloudflare (cloud
// mode), so RealIP() is Cloudflare's edge and CF-Connecting-IP is the client.
func NewAccessKeyAuth(keys AccessKeyAuthenticator, behindCloudflare bool) *AccessKeyAuth {
	return &AccessKeyAuth{keys: keys, failures: NewIPLimiter(AccessKeyFailuresPerMinute), behindCloudflare: behindCloudflare}
}

// ClientIP is the address rate limits key on. Behind Cloudflare it is
// CF-Connecting-IP (RealIP() would be the shared edge, so one client could
// lock out everyone on it); otherwise RealIP(), so a self-host cannot be
// bypassed with a forged header.
func ClientIP(c echo.Context, behindCloudflare bool) string {
	if behindCloudflare {
		if ip := strings.TrimSpace(c.Request().Header.Get("CF-Connecting-IP")); net.ParseIP(ip) != nil {
			return ip
		}
	}
	return c.RealIP()
}

// errResponseWritten tells callers the refusal was already written.
var errResponseWritten = errors.New("response written")

// IsResponseWritten reports whether err means the refusal is already written
// to the client (the caller must return nil).
func IsResponseWritten(err error) bool { return errors.Is(err, errResponseWritten) }

// Verify resolves raw and, on success, sets user_id and the key on c. On a
// refusal it writes the response itself (401 {"error":"invalid_access_key"},
// 429 when this IP failed too often) and returns errResponseWritten; on an
// infrastructure failure it returns a 503 error.
func (a *AccessKeyAuth) Verify(c echo.Context, raw string) (*domain.AccessKey, error) {
	ip := ClientIP(c, a.behindCloudflare)
	if a.failures.Exhausted(ip) {
		_ = c.JSON(http.StatusTooManyRequests, map[string]string{"error": "rate_limited"})
		return nil, errResponseWritten
	}
	key, err := a.keys.Authenticate(c.Request().Context(), raw)
	if errors.Is(err, domain.ErrAccessKeyInvalid) {
		a.failures.Allow(ip)
		_ = c.JSON(http.StatusUnauthorized, map[string]string{"error": ErrorInvalidAccessKey})
		return nil, errResponseWritten
	}
	if err != nil {
		log.Error().Err(err).Msg("Failed to check access key; refusing request")
		return nil, echo.NewHTTPError(http.StatusServiceUnavailable, "unable to verify access key")
	}
	c.Set("user_id", key.UserID)
	c.Set(ctxAccessKey, key)
	return key, nil
}

// AuthMiddleware accepts an access key (Bearer bgk_…) or, for anything
// else, the deployment's normal login token (JWTMiddleware).
func AuthMiddleware(cfg *config.Config, tokenVersions SelfHostTokenVersions, keys *AccessKeyAuth) echo.MiddlewareFunc {
	jwtMW := JWTMiddleware(cfg, tokenVersions)
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		jwtNext := jwtMW(next)
		return func(c echo.Context) error {
			if keys != nil {
				if token, err := extractBearerToken(c); err == nil && IsAccessKey(token) {
					if _, err := keys.Verify(c, token); err != nil {
						if IsResponseWritten(err) {
							return nil
						}
						return err
					}
					return next(c)
				}
			}
			return jwtNext(c)
		}
	}
}

// RefuseAccessKeys answers 403 to requests made with an access key: key
// management, admin and account settings need a normal login.
func RefuseAccessKeys() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			if AccessKeyFromContext(c) != nil {
				return echo.NewHTTPError(http.StatusForbidden, "not available with an access key")
			}
			return next(c)
		}
	}
}

// AccessKeyPolicy limits access key requests to the key's space and rights.
// Normal logins pass through untouched. It must run after the auth
// middleware and before anything that reads the space_id query parameter
// (the subscription/workspace checks), since it fills that parameter in.
//
//   - A space named in the path (:spaceID, :space_id) or in ?space_id= must
//     be the key's space (403 otherwise); a missing ?space_id= is set to it,
//     so handlers that default to the primary space use the key's space.
//   - GET/HEAD are allowed; other methods only for write keys, and only on
//     the routes in writeRoutes ("METHOD /api/v1/path/:param", as registered).
//     Everything else that changes state is account-level (profile,
//     subscription, space administration, credentials) and needs a login.
func AccessKeyPolicy(writeRoutes ...string) echo.MiddlewareFunc {
	allowed := make(map[string]bool, len(writeRoutes))
	for _, r := range writeRoutes {
		allowed[r] = true
	}
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			key := AccessKeyFromContext(c)
			if key == nil {
				return next(c)
			}
			for _, name := range []string{"spaceID", "space_id"} {
				if v := c.Param(name); v != "" && v != key.SpaceID {
					return echo.NewHTTPError(http.StatusForbidden, "access key is limited to its own space")
				}
			}
			req := c.Request()
			query := req.URL.Query()
			if v := strings.TrimSpace(query.Get("space_id")); v != "" {
				if v != key.SpaceID {
					return echo.NewHTTPError(http.StatusForbidden, "access key is limited to its own space")
				}
			} else {
				query.Set("space_id", key.SpaceID)
				req.URL.RawQuery = query.Encode()
				// Echo caches parsed query values; make sure handlers see the new one.
				c.QueryParams().Set("space_id", key.SpaceID)
			}

			switch req.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
				return next(c)
			}
			if !key.CanWrite() {
				return echo.NewHTTPError(http.StatusForbidden, "access key is read-only")
			}
			if !allowed[req.Method+" "+c.Path()] {
				return echo.NewHTTPError(http.StatusForbidden, "not available with an access key")
			}
			return next(c)
		}
	}
}
