package repository

import (
	"context"
	"time"

	"budgero-server/internal/domain"
)

// AccessKeyRepository stores access keys and their pairing bundles.
type AccessKeyRepository interface {
	// Create stores a new access key.
	Create(ctx context.Context, key *domain.AccessKey) error
	// ListForUser returns a user's keys (all spaces), newest first.
	ListForUser(ctx context.Context, userID string) ([]domain.AccessKey, error)
	// GetForUser returns one of a user's keys (ErrAccessKeyNotFound otherwise).
	GetForUser(ctx context.Context, userID, id string) (*domain.AccessKey, error)
	// GetByHash returns a key by the SHA-256 hex of its string.
	GetByHash(ctx context.Context, keyHash string) (*domain.AccessKey, error)
	// Revoke marks a key revoked; false when it was missing or already revoked.
	Revoke(ctx context.Context, userID, id string, at time.Time) (bool, error)
	// MarkUsed records when the key was last used.
	MarkUsed(ctx context.Context, id string, at time.Time) error

	// CreatePairing stores a pairing bundle (ErrPairingExists on a duplicate lookup hash).
	CreatePairing(ctx context.Context, p *domain.AccessKeyPairing) error
	// ConsumePairing returns the ciphertext once; ErrPairingNotFound when
	// missing, consumed or expired at now.
	ConsumePairing(ctx context.Context, lookupHash string, now time.Time) (string, error)
	// DeleteUnconsumedPairings removes a key's pairings not fetched yet.
	DeleteUnconsumedPairings(ctx context.Context, accessKeyID string) error
	// DeleteExpiredPairings removes pairings expired at now.
	DeleteExpiredPairings(ctx context.Context, now time.Time) (int64, error)
}
