package sqlite

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"budgero-server/internal/adapter/driven/sqlite/sqlc"

	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"
)

// Subscriptions that exist before migration 30 count as started, so a later
// webhook for them never sends subscription_started.
func TestSubscriptionStarts_MigrationBackfillsAndClaimsOnce(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "starts.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err = goose.SetDialect("sqlite3"); err != nil {
		t.Fatal(err)
	}
	if err = goose.UpTo(db, "migrations", 29); err != nil {
		t.Fatalf("migrate to 29: %v", err)
	}
	for _, q := range []string{
		`INSERT INTO users (id, name, email, subscription_id, payment_provider) VALUES ('u1', '', 'a@example.com', 'sub_old', 'creem')`,
		`INSERT INTO users (id, name, email, subscription_id, payment_provider) VALUES ('u2', '', 'b@example.com', '123', 'lemonsqueezy')`,
		`INSERT INTO users (id, name, email) VALUES ('u3', '', 'c@example.com')`,
	} {
		if _, err = db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if err = Migrate(db); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	repo := NewEntitlementRepository(sqlc.New(db))
	ctx := context.Background()
	now := time.Now().UTC()
	cases := []struct {
		provider, id string
		want         bool
	}{
		{"creem", "sub_old", false},
		{"lemonsqueezy", "123", false},
		{"creem", "sub_new", true},
		{"creem", "sub_new", false},
		{"googleplay", "sub_new", true},
	}
	for _, c := range cases {
		got, err := repo.ClaimSubscriptionStart(ctx, c.provider, c.id, now)
		if err != nil || got != c.want {
			t.Fatalf("claim %s/%s = %v, %v; want %v", c.provider, c.id, got, err, c.want)
		}
	}
}
