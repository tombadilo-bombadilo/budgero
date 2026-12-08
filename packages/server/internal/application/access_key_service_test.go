package application_test

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"budgero-server/internal/application"
	"budgero-server/internal/domain"
	"budgero-server/internal/testkit"
)

type accessKeyFixture struct {
	db      *sql.DB
	svc     *application.AccessKeyService
	now     time.Time
	userID  string
	spaceID string
	other   string // a space the user is not a member of
}

func newAccessKeyFixture(t *testing.T) *accessKeyFixture {
	t.Helper()
	db, queries, services, _ := testkit.NewTestServices(t, true)
	f := &accessKeyFixture{db: db, now: time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)}
	svc, ok := services.AccessKey.(*application.AccessKeyService)
	if !ok {
		t.Fatal("AccessKey service is not *application.AccessKeyService")
	}
	f.svc = svc
	f.svc.SetClock(func() time.Time { return f.now })
	f.userID = testkit.SeedUser(t, queries, "keys@example.com")
	f.spaceID = testkit.SeedSpace(t, db, queries, f.userID, "Household")
	stranger := testkit.SeedUser(t, queries, "stranger@example.com")
	f.other = testkit.SeedSpace(t, db, queries, stranger, "Not mine")
	return f
}

func TestAccessKeyCreateListRevoke(t *testing.T) {
	f := newAccessKeyFixture(t)
	ctx := context.Background()

	raw, key, err := f.svc.Create(ctx, f.userID, f.spaceID, "  Laptop CLI ", "write", true)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if !strings.HasPrefix(raw, "bgk_") || len(raw) != 4+43 {
		t.Fatalf("key = %q, want bgk_ + 43 base64url chars", raw)
	}
	if key.Name != "Laptop CLI" || key.Rights != "write" || !key.AllowDestructive || key.SpaceID != f.spaceID {
		t.Fatalf("record = %+v", key)
	}
	var stored string
	if e2 := f.db.QueryRow(`SELECT key_hash FROM access_keys WHERE id = ?`, key.ID).Scan(&stored); e2 != nil {
		t.Fatal(e2)
	}
	if stored != application.HashAccessKey(raw) || strings.Contains(stored, raw[4:]) {
		t.Fatalf("stored hash %q is not the SHA-256 of the key", stored)
	}

	// Read keys never allow destructive ops.
	f.now = f.now.Add(time.Second)
	_, readKey, err := f.svc.Create(ctx, f.userID, f.spaceID, "Reader", "read", true)
	if err != nil {
		t.Fatalf("Create read: %v", err)
	}
	if readKey.AllowDestructive {
		t.Fatal("read key kept allowDestructive")
	}

	keys, err := f.svc.List(ctx, f.userID)
	if err != nil || len(keys) != 2 || keys[0].ID != readKey.ID || keys[1].ID != key.ID {
		t.Fatalf("List = %+v, %v (want newest first)", keys, err)
	}

	if err := f.svc.Revoke(ctx, f.userID, key.ID); err != nil {
		t.Fatalf("Revoke: %v", err)
	}
	if err := f.svc.Revoke(ctx, f.userID, key.ID); err != nil {
		t.Fatalf("second Revoke should be a no-op: %v", err)
	}
	if err := f.svc.Revoke(ctx, "someone-else", readKey.ID); !errors.Is(err, domain.ErrAccessKeyNotFound) {
		t.Fatalf("Revoke of another user's key = %v, want not found", err)
	}
	keys, _ = f.svc.List(ctx, f.userID)
	if keys[1].RevokedAt == nil {
		t.Fatal("revoked key has no revokedAt")
	}
}

func TestAccessKeyCreateValidation(t *testing.T) {
	f := newAccessKeyFixture(t)
	ctx := context.Background()
	cases := []struct {
		name, space, keyName, rights string
		want                         error
	}{
		{"empty name", f.spaceID, " ", "read", domain.ErrAccessKeyInvalidInput},
		{"long name", f.spaceID, strings.Repeat("x", 61), "read", domain.ErrAccessKeyInvalidInput},
		{"bad rights", f.spaceID, "k", "admin", domain.ErrAccessKeyInvalidInput},
		{"no space", "", "k", "read", domain.ErrAccessKeyInvalidInput},
		{"not a member", f.other, "k", "read", domain.ErrSpaceAccessDenied},
		{"unknown space", "nope", "k", "read", domain.ErrSpaceAccessDenied},
	}
	for _, c := range cases {
		if _, _, err := f.svc.Create(ctx, f.userID, c.space, c.keyName, c.rights, false); !errors.Is(err, c.want) {
			t.Errorf("%s: err = %v, want %v", c.name, err, c.want)
		}
	}
	if _, _, err := f.svc.Create(ctx, f.userID, f.spaceID, strings.Repeat("é", 60), "read", false); err != nil {
		t.Errorf("60-character name refused: %v", err)
	}
}

func TestAccessKeyAuthenticate(t *testing.T) {
	f := newAccessKeyFixture(t)
	ctx := context.Background()
	raw, key, err := f.svc.Create(ctx, f.userID, f.spaceID, "cli", "read", false)
	if err != nil {
		t.Fatal(err)
	}

	got, err := f.svc.Authenticate(ctx, raw)
	if err != nil || got.ID != key.ID || got.UserID != f.userID || got.SpaceID != f.spaceID {
		t.Fatalf("Authenticate = %+v, %v", got, err)
	}
	for _, bad := range []string{"", "bgk_", "bgk_short", raw + "x", "bgk_" + strings.Repeat("A", 43)} {
		if _, err := f.svc.Authenticate(ctx, bad); !errors.Is(err, domain.ErrAccessKeyInvalid) {
			t.Errorf("Authenticate(%q) = %v, want invalid", bad, err)
		}
	}

	// Revocation on this instance takes effect at once, despite the cache.
	if err := f.svc.Revoke(ctx, f.userID, key.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.Authenticate(ctx, raw); !errors.Is(err, domain.ErrAccessKeyInvalid) {
		t.Fatalf("revoked key = %v, want invalid", err)
	}
}

func TestAccessKeyStopsWhenMembershipEnds(t *testing.T) {
	f := newAccessKeyFixture(t)
	ctx := context.Background()
	raw, _, err := f.svc.Create(ctx, f.userID, f.spaceID, "cli", "write", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.Authenticate(ctx, raw); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`DELETE FROM budget_space_members WHERE space_id = ? AND user_id = ?`, f.spaceID, f.userID); err != nil {
		t.Fatal(err)
	}
	// Cached for up to 30 s, then refused.
	if _, err := f.svc.Authenticate(ctx, raw); err != nil {
		t.Fatalf("within cache window: %v", err)
	}
	f.now = f.now.Add(31 * time.Second)
	if _, err := f.svc.Authenticate(ctx, raw); !errors.Is(err, domain.ErrAccessKeyInvalid) {
		t.Fatalf("after membership removal = %v, want invalid", err)
	}
}

func TestAccessKeyLastUsedThrottled(t *testing.T) {
	f := newAccessKeyFixture(t)
	ctx := context.Background()
	raw, key, err := f.svc.Create(ctx, f.userID, f.spaceID, "cli", "read", false)
	if err != nil {
		t.Fatal(err)
	}
	lastUsed := func() time.Time {
		t.Helper()
		var v sql.NullTime
		if err := f.db.QueryRow(`SELECT last_used_at FROM access_keys WHERE id = ?`, key.ID).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v.Time.UTC()
	}
	start := f.now
	if _, err := f.svc.Authenticate(ctx, raw); err != nil {
		t.Fatal(err)
	}
	if got := lastUsed(); !got.Equal(start) {
		t.Fatalf("first use last_used_at = %v, want %v", got, start)
	}
	f.now = start.Add(40 * time.Second)
	if _, err := f.svc.Authenticate(ctx, raw); err != nil {
		t.Fatal(err)
	}
	if got := lastUsed(); !got.Equal(start) {
		t.Fatalf("use 40 s later wrote last_used_at = %v", got)
	}
	f.now = start.Add(61 * time.Second)
	if _, err := f.svc.Authenticate(ctx, raw); err != nil {
		t.Fatal(err)
	}
	if got := lastUsed(); !got.Equal(f.now) {
		t.Fatalf("use 61 s later: last_used_at = %v, want %v", got, f.now)
	}
}

func TestAccessKeyPairingSingleUseAndExpiry(t *testing.T) {
	f := newAccessKeyFixture(t)
	ctx := context.Background()
	_, key, err := f.svc.Create(ctx, f.userID, f.spaceID, "cli", "write", false)
	if err != nil {
		t.Fatal(err)
	}
	lookupA := strings.Repeat("ab", 32)
	lookupB := strings.Repeat("cd", 32)

	expiresAt, err := f.svc.CreatePairing(ctx, f.userID, lookupA, "c2VjcmV0", key.ID)
	if err != nil {
		t.Fatalf("CreatePairing: %v", err)
	}
	if !expiresAt.Equal(f.now.Add(10 * time.Minute)) {
		t.Fatalf("expiresAt = %v", expiresAt)
	}
	if _, e2 := f.svc.CreatePairing(ctx, f.userID, lookupA, "c2VjcmV0", key.ID); !errors.Is(e2, domain.ErrPairingExists) {
		t.Fatalf("duplicate lookupId = %v, want exists", e2)
	}
	var stored string
	if e2 := f.db.QueryRow(`SELECT lookup_hash FROM access_key_pairings`).Scan(&stored); e2 != nil {
		t.Fatal(e2)
	}
	if stored == lookupA || stored != application.HashAccessKey(lookupA) {
		t.Fatalf("lookup id stored as %q, want its SHA-256", stored)
	}

	got, err := f.svc.ConsumePairing(ctx, lookupA)
	if err != nil || got != "c2VjcmV0" {
		t.Fatalf("first fetch = %q, %v", got, err)
	}
	if _, e2 := f.svc.ConsumePairing(ctx, lookupA); !errors.Is(e2, domain.ErrPairingNotFound) {
		t.Fatalf("second fetch = %v, want not found", e2)
	}
	var left string
	_ = f.db.QueryRow(`SELECT ciphertext FROM access_key_pairings`).Scan(&left)
	if left != "" {
		t.Fatal("consumed pairing still holds its ciphertext")
	}

	// Expiry: 404 after 10 minutes, and the sweep deletes the row.
	if _, e2 := f.svc.CreatePairing(ctx, f.userID, lookupB, "c2VjcmV0", key.ID); e2 != nil {
		t.Fatal(e2)
	}
	f.now = f.now.Add(10*time.Minute + time.Second)
	if _, e2 := f.svc.ConsumePairing(ctx, lookupB); !errors.Is(e2, domain.ErrPairingNotFound) {
		t.Fatalf("expired fetch = %v, want not found", e2)
	}
	n, err := f.svc.SweepPairings(ctx)
	if err != nil || n != 2 {
		t.Fatalf("sweep = %d, %v (want both rows gone)", n, err)
	}
}

func TestAccessKeyPairingValidationAndRevoke(t *testing.T) {
	f := newAccessKeyFixture(t)
	ctx := context.Background()
	_, key, err := f.svc.Create(ctx, f.userID, f.spaceID, "cli", "write", false)
	if err != nil {
		t.Fatal(err)
	}
	good := strings.Repeat("0", 64)
	cases := []struct {
		name, lookup, ciphertext, keyID string
		want                            error
	}{
		{"upper-case lookup", strings.Repeat("A", 64), "AAAA", key.ID, domain.ErrAccessKeyInvalidInput},
		{"short lookup", "abc", "AAAA", key.ID, domain.ErrAccessKeyInvalidInput},
		{"not base64", good, "%%%", key.ID, domain.ErrAccessKeyInvalidInput},
		{"too big", good, strings.Repeat("A", 8192+4), key.ID, domain.ErrAccessKeyInvalidInput},
		{"empty", good, "", key.ID, domain.ErrAccessKeyInvalidInput},
		{"unknown key", good, "AAAA", "nope", domain.ErrAccessKeyNotFound},
	}
	for _, c := range cases {
		if _, err := f.svc.CreatePairing(ctx, f.userID, c.lookup, c.ciphertext, c.keyID); !errors.Is(err, c.want) {
			t.Errorf("%s: err = %v, want %v", c.name, err, c.want)
		}
	}
	if _, err := f.svc.CreatePairing(ctx, "intruder", good, "AAAA", key.ID); !errors.Is(err, domain.ErrAccessKeyNotFound) {
		t.Errorf("pairing for another user's key = %v, want not found", err)
	}

	if _, err := f.svc.CreatePairing(ctx, f.userID, good, "AAAA", key.ID); err != nil {
		t.Fatal(err)
	}
	if err := f.svc.Revoke(ctx, f.userID, key.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.ConsumePairing(ctx, good); !errors.Is(err, domain.ErrPairingNotFound) {
		t.Fatalf("pairing of a revoked key = %v, want not found", err)
	}
	if _, err := f.svc.CreatePairing(ctx, f.userID, strings.Repeat("1", 64), "AAAA", key.ID); !errors.Is(err, domain.ErrAccessKeyNotFound) {
		t.Fatalf("pairing for a revoked key = %v, want not found", err)
	}
}

// The app may upload a new pairing for the same key after a code expires,
// and deletes a fresh key when its pairing upload fails.
func TestAccessKeySeveralPairingsPerKeyAndRevokeRightAfterCreate(t *testing.T) {
	f := newAccessKeyFixture(t)
	ctx := context.Background()
	_, key, err := f.svc.Create(ctx, f.userID, f.spaceID, "cli", "write", false)
	if err != nil {
		t.Fatal(err)
	}
	first, second := strings.Repeat("1", 64), strings.Repeat("2", 64)
	if _, e2 := f.svc.CreatePairing(ctx, f.userID, first, "AAAA", key.ID); e2 != nil {
		t.Fatal(e2)
	}
	f.now = f.now.Add(11 * time.Minute) // the first code expired
	if _, e2 := f.svc.CreatePairing(ctx, f.userID, second, "BBBB", key.ID); e2 != nil {
		t.Fatalf("second pairing for the same key: %v", e2)
	}
	third := strings.Repeat("3", 64)
	if _, e2 := f.svc.CreatePairing(ctx, f.userID, third, "CCCC", key.ID); e2 != nil {
		t.Fatalf("third (concurrent) pairing for the same key: %v", e2)
	}
	if got, e2 := f.svc.ConsumePairing(ctx, second); e2 != nil || got != "BBBB" {
		t.Fatalf("second pairing fetch = %q, %v", got, e2)
	}

	_, fresh, err := f.svc.Create(ctx, f.userID, f.spaceID, "new", "read", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.svc.Revoke(ctx, f.userID, fresh.ID); err != nil {
		t.Fatalf("revoke right after create: %v", err)
	}
}
