// Package polar implements the PaymentProvider port with Polar.
package polar

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"

	"budgero-server/internal/config"
)

const (
	productionBaseURL = "https://api.polar.sh"
	sandboxBaseURL    = "https://sandbox-api.polar.sh"
)

// Client talks to the Polar API.
type Client struct {
	token         string
	baseURL       string
	webhookSecret string
	sandbox       bool
	httpClient    *http.Client
	now           func() time.Time
}

// NewClientWithConfig creates a Polar client from config.
func NewClientWithConfig(cfg *config.Config) *Client {
	base := productionBaseURL
	if cfg.Polar.IsSandbox() {
		base = sandboxBaseURL
	}
	if cfg.Polar.APIBaseURL != "" {
		base = cfg.Polar.APIBaseURL
	}
	return &Client{
		token:         cfg.Polar.AccessToken,
		baseURL:       base,
		webhookSecret: cfg.Polar.WebhookSecret,
		sandbox:       cfg.Polar.IsSandbox(),
		httpClient:    &http.Client{Timeout: 15 * time.Second},
		now:           time.Now,
	}
}

// NewClient creates a client against baseURL (tests).
func NewClient(token, baseURL, webhookSecret string, sandbox bool) *Client {
	return &Client{
		token:         token,
		baseURL:       baseURL,
		webhookSecret: webhookSecret,
		sandbox:       sandbox,
		httpClient:    &http.Client{Timeout: 15 * time.Second},
		now:           time.Now,
	}
}

// IsSandbox reports whether the client talks to the sandbox.
func (c *Client) IsSandbox() bool { return c.sandbox }

// APIError is an error response from Polar.
type APIError struct {
	Status int
	Body   string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("polar: %d: %s", e.Status, e.Body)
}

func (c *Client) do(ctx context.Context, method, path string, query url.Values, body, out interface{}) error {
	var reader io.Reader = http.NoBody
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("polar: marshal request: %w", err)
		}
		reader = bytes.NewReader(buf)
	}
	u := c.baseURL + path
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, u, reader)
	if err != nil {
		return fmt.Errorf("polar: create request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("polar: %s %s: %w", method, path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("polar: read response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b := string(raw)
		if len(b) > 500 {
			b = b[:500]
		}
		return &APIError{Status: resp.StatusCode, Body: b}
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("polar: decode %s %s: %w", method, path, err)
	}
	return nil
}
