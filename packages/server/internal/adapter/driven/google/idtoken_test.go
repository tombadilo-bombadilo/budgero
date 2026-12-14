package google

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const testAudience = "web-client.apps.googleusercontent.com"

func newTestVerifier(t *testing.T) (*IDTokenVerifier, func(claims jwt.MapClaims, kid string, key *rsa.PrivateKey) string, *rsa.PrivateKey) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kid": "k1", "kty": "RSA",
			"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
		}}})
	}))
	t.Cleanup(srv.Close)
	sign := func(claims jwt.MapClaims, kid string, k *rsa.PrivateKey) string {
		tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
		tok.Header["kid"] = kid
		s, err := tok.SignedString(k)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	return NewIDTokenVerifier(testAudience).WithCertsURL(srv.URL), sign, key
}

func validClaims() jwt.MapClaims {
	return jwt.MapClaims{
		"iss": "https://accounts.google.com", "aud": testAudience, "sub": "1234",
		"azp":   "android-client.apps.googleusercontent.com",
		"email": "ana@example.com", "email_verified": true,
		"given_name": "Ana", "family_name": "Test",
		"exp": time.Now().Add(time.Hour).Unix(),
	}
}

func TestVerifyAcceptsGoogleToken(t *testing.T) {
	v, sign, key := newTestVerifier(t)
	id, err := v.Verify(context.Background(), sign(validClaims(), "k1", key))
	if err != nil {
		t.Fatal(err)
	}
	if id.Email != "ana@example.com" || id.Subject != "1234" || id.FirstName != "Ana" || id.LastName != "Test" {
		t.Fatalf("unexpected identity: %+v", id)
	}
}

func TestVerifyRefusesBadTokens(t *testing.T) {
	v, sign, key := newTestVerifier(t)
	other, _ := rsa.GenerateKey(rand.Reader, 2048)
	change := func(k string, val any) jwt.MapClaims { c := validClaims(); c[k] = val; return c }
	noExp := validClaims()
	delete(noExp, "exp")
	hs := jwt.NewWithClaims(jwt.SigningMethodHS256, validClaims())
	hs.Header["kid"] = "k1"
	hsToken, _ := hs.SignedString([]byte("secret"))

	cases := map[string]string{
		"other audience":   sign(change("aud", "someone-else"), "k1", key),
		"other issuer":     sign(change("iss", "https://evil.example"), "k1", key),
		"expired":          sign(change("exp", time.Now().Add(-time.Hour).Unix()), "k1", key),
		"no expiry":        sign(noExp, "k1", key),
		"unverified email": sign(change("email_verified", false), "k1", key),
		"no email":         sign(change("email", ""), "k1", key),
		"wrong key":        sign(validClaims(), "k1", other),
		"unknown kid":      sign(validClaims(), "k2", key),
		"hmac":             hsToken,
		"garbage":          "abc",
	}
	for name, token := range cases {
		if _, err := v.Verify(context.Background(), token); !errors.Is(err, ErrInvalidToken) {
			t.Errorf("%s: want ErrInvalidToken, got %v", name, err)
		}
	}
}
