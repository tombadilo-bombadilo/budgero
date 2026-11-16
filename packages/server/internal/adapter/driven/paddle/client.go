// Package paddle implements the PaymentProvider port with Paddle Billing.
package paddle

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"

	"budgero-server/internal/config"
)

const (
	productionBaseURL = "https://api.paddle.com"
	sandboxBaseURL    = "https://sandbox-api.paddle.com"
)

// Client talks to the Paddle Billing API.
type Client struct {
	apiKey        string
	baseURL       string
	webhookSecret string
	sandbox       bool
	httpClient    *http.Client
	now           func() time.Time
}

// NewClientWithConfig creates a Paddle client from config.
func NewClientWithConfig(cfg *config.Config) *Client {
	base := productionBaseURL
	if cfg.Paddle.IsSandbox() {
		base = sandboxBaseURL
	}
	if cfg.Paddle.APIBaseURL != "" {
		base = cfg.Paddle.APIBaseURL
	}
	return &Client{
		apiKey:        cfg.Paddle.APIKey,
		baseURL:       base,
		webhookSecret: cfg.Paddle.WebhookSecret,
		sandbox:       cfg.Paddle.IsSandbox(),
		httpClient:    &http.Client{Timeout: 10 * time.Second},
		now:           time.Now,
	}
}

// NewClient creates a client against baseURL (tests).
func NewClient(apiKey, baseURL, webhookSecret string) *Client {
	return &Client{
		apiKey:        apiKey,
		baseURL:       baseURL,
		webhookSecret: webhookSecret,
		httpClient:    &http.Client{Timeout: 10 * time.Second},
		now:           time.Now,
	}
}

// IsSandbox reports whether the client talks to the sandbox.
func (c *Client) IsSandbox() bool { return c.sandbox }

// APIError is an error response from Paddle.
type APIError struct {
	Status int
	Code   string `json:"code"`
	Detail string `json:"detail"`
}

func (e *APIError) Error() string {
	return fmt.Sprintf("paddle: %d %s: %s", e.Status, e.Code, e.Detail)
}

// IsAPIErrorCode reports whether err is a Paddle API error with the given code.
func IsAPIErrorCode(err error, code string) bool {
	var apiErr *APIError
	return errors.As(err, &apiErr) && apiErr.Code == code
}

// do sends a request and decodes the response's "data" into out (if non-nil).
func (c *Client) do(ctx context.Context, method, path string, query url.Values, body, out interface{}) error {
	var reader io.Reader = http.NoBody
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("paddle: marshal request: %w", err)
		}
		reader = bytes.NewReader(buf)
	}
	u := c.baseURL + path
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, u, reader)
	if err != nil {
		return fmt.Errorf("paddle: create request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("paddle: %s %s: %w", method, path, err)
	}
	defer func() { _ = resp.Body.Close() }()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("paddle: read response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var envelope struct {
			Error APIError `json:"error"`
		}
		_ = json.Unmarshal(raw, &envelope)
		envelope.Error.Status = resp.StatusCode
		if envelope.Error.Code == "" {
			envelope.Error.Detail = string(raw)
		}
		return &envelope.Error
	}
	if out == nil {
		return nil
	}
	envelope := struct {
		Data interface{} `json:"data"`
	}{Data: out}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return fmt.Errorf("paddle: decode %s %s: %w", method, path, err)
	}
	return nil
}
