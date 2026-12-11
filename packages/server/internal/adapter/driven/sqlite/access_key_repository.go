package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"budgero-server/internal/adapter/driven/sqlite/sqlc"
	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/repository"
)

// AccessKeyRepository implements repository.AccessKeyRepository using SQLite.
type AccessKeyRepository struct {
	queries *sqlc.Queries
}

// NewAccessKeyRepository creates a new AccessKeyRepository.
func NewAccessKeyRepository(queries *sqlc.Queries) *AccessKeyRepository {
	return &AccessKeyRepository{queries: queries}
}

var _ repository.AccessKeyRepository = (*AccessKeyRepository)(nil)

func toAccessKey(row *sqlc.AccessKey) *domain.AccessKey {
	k := &domain.AccessKey{
		ID:               row.ID,
		UserID:           row.UserID,
		SpaceID:          row.SpaceID,
		Name:             row.Name,
		KeyHash:          row.KeyHash,
		Rights:           row.Rights,
		AllowDestructive: row.AllowDestructive,
		CreatedAt:        row.CreatedAt.UTC(),
	}
	if row.LastUsedAt.Valid {
		t := row.LastUsedAt.Time.UTC()
		k.LastUsedAt = &t
	}
	if row.RevokedAt.Valid {
		t := row.RevokedAt.Time.UTC()
		k.RevokedAt = &t
	}
	return k
}

// Create stores a new access key.
func (r *AccessKeyRepository) Create(ctx context.Context, key *domain.AccessKey) error {
	return r.queries.InsertAccessKey(ctx, sqlc.InsertAccessKeyParams{
		ID:               key.ID,
		UserID:           key.UserID,
		SpaceID:          key.SpaceID,
		Name:             key.Name,
		KeyHash:          key.KeyHash,
		Rights:           key.Rights,
		AllowDestructive: key.AllowDestructive,
		CreatedAt:        key.CreatedAt.UTC(),
	})
}

// ListForUser returns a user's keys, newest first.
func (r *AccessKeyRepository) ListForUser(ctx context.Context, userID string) ([]domain.AccessKey, error) {
	rows, err := r.queries.ListAccessKeysForUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	keys := make([]domain.AccessKey, 0, len(rows))
	for i := range rows {
		keys = append(keys, *toAccessKey(&rows[i]))
	}
	return keys, nil
}

// GetForUser returns one of a user's keys.
func (r *AccessKeyRepository) GetForUser(ctx context.Context, userID, id string) (*domain.AccessKey, error) {
	row, err := r.queries.GetAccessKeyForUser(ctx, sqlc.GetAccessKeyForUserParams{ID: id, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, domain.ErrAccessKeyNotFound
	}
	if err != nil {
		return nil, err
	}
	return toAccessKey(&row), nil
}

// GetByHash returns a key by its hash.
func (r *AccessKeyRepository) GetByHash(ctx context.Context, keyHash string) (*domain.AccessKey, error) {
	row, err := r.queries.GetAccessKeyByHash(ctx, keyHash)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, domain.ErrAccessKeyNotFound
	}
	if err != nil {
		return nil, err
	}
	return toAccessKey(&row), nil
}

// Revoke marks a key revoked.
func (r *AccessKeyRepository) Revoke(ctx context.Context, userID, id string, at time.Time) (bool, error) {
	n, err := r.queries.RevokeAccessKey(ctx, sqlc.RevokeAccessKeyParams{
		RevokedAt: sql.NullTime{Time: at.UTC(), Valid: true},
		ID:        id,
		UserID:    userID,
	})
	return n > 0, err
}

// MarkUsed records when the key was last used.
func (r *AccessKeyRepository) MarkUsed(ctx context.Context, id string, at time.Time) error {
	return r.queries.MarkAccessKeyUsed(ctx, sqlc.MarkAccessKeyUsedParams{
		LastUsedAt: sql.NullTime{Time: at.UTC(), Valid: true},
		ID:         id,
	})
}

// CreatePairing stores a pairing bundle.
func (r *AccessKeyRepository) CreatePairing(ctx context.Context, p *domain.AccessKeyPairing) error {
	err := r.queries.InsertAccessKeyPairing(ctx, sqlc.InsertAccessKeyPairingParams{
		LookupHash:  p.LookupHash,
		Ciphertext:  p.Ciphertext,
		AccessKeyID: p.AccessKeyID,
		UserID:      p.UserID,
		ExpiresAt:   p.ExpiresAt.Unix(),
	})
	if err != nil && isUniqueViolation(err) {
		return domain.ErrPairingExists
	}
	return err
}

// ConsumePairing returns a pairing's ciphertext exactly once. The consumed
// flag is set in the same statement that reads it, so two concurrent fetches
// can't both succeed; the ciphertext is then blanked.
func (r *AccessKeyRepository) ConsumePairing(ctx context.Context, lookupHash string, now time.Time) (string, error) {
	ciphertext, err := r.queries.ConsumeAccessKeyPairing(ctx, sqlc.ConsumeAccessKeyPairingParams{
		LookupHash: lookupHash,
		ExpiresAt:  now.Unix(),
	})
	if errors.Is(err, sql.ErrNoRows) {
		return "", domain.ErrPairingNotFound
	}
	if err != nil {
		return "", err
	}
	_ = r.queries.ClearAccessKeyPairingCiphertext(ctx, lookupHash)
	return ciphertext, nil
}

// DeleteUnconsumedPairings removes a key's pairings that were not fetched.
func (r *AccessKeyRepository) DeleteUnconsumedPairings(ctx context.Context, accessKeyID string) error {
	return r.queries.DeleteUnconsumedAccessKeyPairings(ctx, accessKeyID)
}

// DeleteExpiredPairings removes expired pairings.
func (r *AccessKeyRepository) DeleteExpiredPairings(ctx context.Context, now time.Time) (int64, error) {
	return r.queries.DeleteExpiredAccessKeyPairings(ctx, now.Unix())
}

func isUniqueViolation(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique constraint") || strings.Contains(msg, "primary key")
}
