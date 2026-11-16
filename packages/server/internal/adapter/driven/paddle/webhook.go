package paddle

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"time"

	"github.com/rs/zerolog/log"
)

// SignatureTolerance is how old a webhook signature may be. Paddle signs each
// delivery attempt afresh, so this only has to cover transit and clock skew;
// it stops captured requests from being replayed later.
const SignatureTolerance = 5 * time.Minute

// VerifyWebhookSignature checks a Paddle-Signature header
// ("ts=<unix>;h1=<hex hmac>"): h1 = HMAC-SHA256(secret, ts + ":" + body).
// Paddle may send several h1 values while a secret is rotated; any match passes.
func (c *Client) VerifyWebhookSignature(payload []byte, header string) bool {
	if c.webhookSecret == "" {
		log.Warn().Msg("Paddle webhook secret not configured; rejecting webhook")
		return false
	}
	var ts string
	var sigs []string
	for _, part := range strings.Split(header, ";") {
		k, v, ok := strings.Cut(strings.TrimSpace(part), "=")
		if !ok {
			continue
		}
		switch k {
		case "ts":
			ts = v
		case "h1":
			sigs = append(sigs, v)
		}
	}
	if ts == "" || len(sigs) == 0 {
		return false
	}
	unix, err := strconv.ParseInt(ts, 10, 64)
	if err != nil {
		return false
	}
	age := c.now().Sub(time.Unix(unix, 0))
	if age > SignatureTolerance || age < -SignatureTolerance {
		return false
	}

	mac := hmac.New(sha256.New, []byte(c.webhookSecret))
	mac.Write([]byte(ts + ":"))
	mac.Write(payload)
	expected := hex.EncodeToString(mac.Sum(nil))
	for _, sig := range sigs {
		if hmac.Equal([]byte(expected), []byte(sig)) {
			return true
		}
	}
	return false
}

// SignPayload builds a Paddle-Signature header for payload (tests, local QA).
func SignPayload(secret string, payload []byte, at time.Time) string {
	ts := strconv.FormatInt(at.Unix(), 10)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ts + ":"))
	mac.Write(payload)
	return "ts=" + ts + ";h1=" + hex.EncodeToString(mac.Sum(nil))
}
