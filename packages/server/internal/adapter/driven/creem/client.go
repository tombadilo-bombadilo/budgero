// Package creem implements the PaymentProvider port with Creem.
package creem

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"budgero-server/internal/config"
)

const (
	liveBaseURL = "https://api.creem.io"
	testBaseURL = "https://test-api.creem.io"
)

// Client talks to the Creem API.
type Client struct {
	apiKey        string
	baseURL       string
	webhookSecret string
	test          bool
	httpClient    *http.Client
}

// NewClientWithConfig creates a Creem client from config.
func NewClientWithConfig(cfg *config.Config) *Client {
	base := liveBaseURL
	if cfg.Creem.IsTest() {
		base = testBaseURL
	}
	if cfg.Creem.APIBaseURL != "" {
		base = cfg.Creem.APIBaseURL
	}
	return &Client{
		apiKey:        cfg.Creem.APIKey,
		baseURL:       base,
		webhookSecret: cfg.Creem.WebhookSecret,
		test:          cfg.Creem.IsTest(),
		httpClient:    &http.Client{Timeout: 15 * time.Second},
	}
}

// NewClient creates a client against baseURL (tests).
func NewClient(apiKey, baseURL, webhookSecret string) *Client {
	return &Client{
		apiKey:        apiKey,
		baseURL:       baseURL,
		webhookSecret: webhookSecret,
		test:          strings.HasPrefix(apiKey, "creem_test_"),
		httpClient:    &http.Client{Timeout: 15 * time.Second},
	}
}

// IsTest reports whether the client uses a test-mode key.
func (c *Client) IsTest() bool { return c.test }

// APIError is an error response from Creem.
type APIError struct {
	Status  int
	TraceID string
	Message string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("creem: %d: %s (trace %s)", e.Status, e.Message, e.TraceID)
}

// do sends a request and decodes the JSON response into out (if non-nil).
func (c *Client) do(ctx context.Context, method, path string, query url.Values, body, out interface{}) error {
	var reader io.Reader = http.NoBody
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("creem: marshal request: %w", err)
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
		return fmt.Errorf("creem: create request: %w", err)
	}
	req.Header.Set("x-api-key", c.apiKey)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("creem: %s %s: %w", method, path, err)
	}
	defer func() { _ = resp.Body.Close() }()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("creem: read response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var e struct {
			TraceID string          `json:"trace_id"`
			Message json.RawMessage `json:"message"`
		}
		_ = json.Unmarshal(raw, &e)
		msg := string(e.Message)
		var parts []string
		if json.Unmarshal(e.Message, &parts) == nil {
			msg = strings.Join(parts, "; ")
		}
		if msg == "" {
			msg = string(raw)
		}
		return &APIError{Status: resp.StatusCode, TraceID: e.TraceID, Message: msg}
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("creem: decode %s %s: %w", method, path, err)
	}
	return nil
}
