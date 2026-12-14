// Package googleplay implements the PaymentProvider port with Google Play
// subscriptions, bought in the Android app.
package googleplay

import (
	"bytes"
	"context"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"budgero-server/internal/config"
)

const (
	defaultBaseURL  = "https://androidpublisher.googleapis.com"
	defaultTokenURL = "https://oauth2.googleapis.com/token" //nolint:gosec // G101: a URL, not a credential
	publisherScope  = "https://www.googleapis.com/auth/androidpublisher"
	requestTimeout  = 15 * time.Second
)

// Client talks to the Google Play Developer API as a service account.
type Client struct {
	packageName string
	productID   string
	baseURL     string

	email    string
	keyID    string
	key      *rsa.PrivateKey
	tokenURL string

	httpClient *http.Client

	mu          sync.Mutex
	accessToken string
	expires     time.Time
}

type serviceAccount struct {
	ClientEmail  string `json:"client_email"`
	PrivateKeyID string `json:"private_key_id"`
	PrivateKey   string `json:"private_key"`
	TokenURI     string `json:"token_uri"`
}

// NewClient creates a client from the service account key in cfg.
func NewClient(cfg *config.GooglePlayConfig) (*Client, error) {
	var sa serviceAccount
	if err := json.Unmarshal([]byte(cfg.ServiceAccountJSON), &sa); err != nil {
		// The error text could quote the key file, so it is left out.
		return nil, errors.New("googleplay: service account key is not valid JSON")
	}
	key, err := jwt.ParseRSAPrivateKeyFromPEM([]byte(sa.PrivateKey))
	if err != nil || sa.ClientEmail == "" {
		return nil, errors.New("googleplay: service account key is incomplete")
	}
	c := &Client{
		packageName: cfg.PackageName,
		productID:   cfg.ProductID,
		baseURL:     defaultBaseURL,
		email:       sa.ClientEmail,
		keyID:       sa.PrivateKeyID,
		key:         key,
		tokenURL:    defaultTokenURL,
		httpClient:  &http.Client{Timeout: requestTimeout},
	}
	if sa.TokenURI != "" {
		c.tokenURL = sa.TokenURI
	}
	if cfg.APIBaseURL != "" {
		c.baseURL = strings.TrimRight(cfg.APIBaseURL, "/")
	}
	return c, nil
}

// PackageName is the Android application ID.
func (c *Client) PackageName() string { return c.packageName }

// ProductID is the Play subscription product.
func (c *Client) ProductID() string { return c.productID }

// APIError is an error response from Google.
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string { return fmt.Sprintf("googleplay: %d: %s", e.Status, e.Message) }

// IsUnknownToken reports that Google does not know the purchase token.
func IsUnknownToken(err error) bool {
	var e *APIError
	return errors.As(err, &e) && (e.Status == http.StatusNotFound || e.Status == http.StatusBadRequest)
}

// isGone reports a purchase Google no longer keeps (60 days after it expired).
func isGone(err error) bool {
	var e *APIError
	return errors.As(err, &e) && e.Status == http.StatusGone
}

// token returns a cached OAuth access token, or a new one for a signed assertion.
func (c *Client) token(ctx context.Context) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	if c.accessToken != "" && now.Before(c.expires) {
		return c.accessToken, nil
	}
	assertion := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"iss": c.email, "scope": publisherScope, "aud": c.tokenURL,
		"iat": now.Unix(), "exp": now.Add(time.Hour).Unix(),
	})
	if c.keyID != "" {
		assertion.Header["kid"] = c.keyID
	}
	signed, err := assertion.SignedString(c.key)
	if err != nil {
		return "", fmt.Errorf("googleplay: sign assertion: %w", err)
	}
	form := url.Values{"grant_type": {"urn:ietf:params:oauth:grant-type:jwt-bearer"}, "assertion": {signed}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", fmt.Errorf("googleplay: token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("googleplay: token request: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		// Never an APIError: a 400 here is our credentials, not the purchase.
		return "", fmt.Errorf("googleplay: token request refused with status %d", resp.StatusCode)
	}
	var out struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil || out.AccessToken == "" {
		return "", errors.New("googleplay: token response without access token")
	}
	c.accessToken = out.AccessToken
	c.expires = now.Add(time.Duration(out.ExpiresIn)*time.Second - time.Minute)
	return c.accessToken, nil
}

func (c *Client) do(ctx context.Context, method, path string, body, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	token, err := c.token(ctx)
	if err != nil {
		return err
	}
	var reader io.Reader = http.NoBody
	if body != nil {
		buf, marshalErr := json.Marshal(body)
		if marshalErr != nil {
			return fmt.Errorf("googleplay: marshal request: %w", marshalErr)
		}
		reader = bytes.NewReader(buf)
	}
	u := c.baseURL + "/androidpublisher/v3/applications/" + url.PathEscape(c.packageName) + path
	req, err := http.NewRequestWithContext(ctx, method, u, reader)
	if err != nil {
		return errors.New("googleplay: create request")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("googleplay: request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("googleplay: read response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var e struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(raw, &e)
		return &APIError{Status: resp.StatusCode, Message: e.Error.Message}
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("googleplay: decode response: %w", err)
	}
	return nil
}

func (c *Client) getSubscription(ctx context.Context, token string) (*subscriptionPurchase, error) {
	var sub subscriptionPurchase
	if err := c.do(ctx, http.MethodGet, "/purchases/subscriptionsv2/tokens/"+url.PathEscape(token), nil, &sub); err != nil {
		return nil, err
	}
	return &sub, nil
}

// cancelType is who stops the subscription. A user's cancel can be undone in
// the Play store until the period ends; a developer's cannot.
type cancelType string

const (
	cancelByUser      cancelType = "USER_REQUESTED_STOP_RENEWALS"
	cancelByDeveloper cancelType = "DEVELOPER_REQUESTED_STOP_PAYMENTS"
)

func (c *Client) cancel(ctx context.Context, token string, kind cancelType) error {
	body := map[string]any{"cancellationContext": map[string]any{"cancellationType": kind}}
	return c.do(ctx, http.MethodPost, "/purchases/subscriptionsv2/tokens/"+url.PathEscape(token)+":cancel", body, nil)
}

func (c *Client) acknowledge(ctx context.Context, token string) error {
	path := "/purchases/subscriptions/" + url.PathEscape(c.productID) + "/tokens/" + url.PathEscape(token) + ":acknowledge"
	return c.do(ctx, http.MethodPost, path, map[string]any{}, nil)
}
