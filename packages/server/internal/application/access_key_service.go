package application

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"budgero-server/internal/domain"
	"budgero-server/internal/port/driven/repository"
	"budgero-server/internal/port/driving"

	"github.com/google/uuid"
	"github.com/rs/zerolog/log"
)

const (
	// accessKeyCacheTTL bounds how long a key lookup (and its membership
	// check) is reused. Revocation on this instance evicts at once.
	accessKeyCacheTTL = 30 * time.Second
	// accessKeyUsedInterval: last_used_at is written at most this often per key.
	accessKeyUsedInterval = time.Minute
	accessKeySecretBytes  = 32
)

var (
	accessKeyPattern = regexp.MustCompile(`^bgk_[A-Za-z0-9_-]{43}$`)
	lookupIDPattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

type accessKeyCacheEntry struct {
	key     domain.AccessKey
	expires time.Time
}

// AccessKeyService implements driving.AccessKeyService.
type AccessKeyService struct {
	repo   repository.AccessKeyRepository
	spaces repository.SpaceRepository
	now    func() time.Time

	mu       sync.Mutex
	cache    map[string]accessKeyCacheEntry // key hash -> entry
	lastUsed map[string]time.Time           // key id -> last time last_used_at was written
}

// NewAccessKeyService creates a new AccessKeyService.
func NewAccessKeyService(repo repository.AccessKeyRepository, spaces repository.SpaceRepository) *AccessKeyService {
	return &AccessKeyService{
		repo:     repo,
		spaces:   spaces,
		now:      func() time.Time { return time.Now().UTC() },
		cache:    make(map[string]accessKeyCacheEntry),
		lastUsed: make(map[string]time.Time),
	}
}

var _ driving.AccessKeyService = (*AccessKeyService)(nil)

// SetClock replaces the service clock (tests).
func (s *AccessKeyService) SetClock(now func() time.Time) { s.now = now }

// HashAccessKey returns the stored form of a key or lookup id: SHA-256 hex.
func HashAccessKey(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func (s *AccessKeyService) isMember(ctx context.Context, userID, spaceID string) (bool, error) {
	status, err := s.spaces.GetMemberInvitationStatus(ctx, spaceID, userID)
	if err != nil {
		if errors.Is(err, domain.ErrSpaceNotFound) || errors.Is(err, domain.ErrSpaceAccessDenied) {
			return false, nil
		}
		return false, err
	}
	return strings.EqualFold(status, domain.InvitationAccepted), nil
}

// Create makes a new key for one of the user's spaces and returns the key
// string (shown once) with its stored record.
func (s *AccessKeyService) Create(ctx context.Context, userID, spaceID, name, rights string, allowDestructive bool) (string, *domain.AccessKey, error) {
	name = strings.TrimSpace(name)
	spaceID = strings.TrimSpace(spaceID)
	if name == "" || utf8.RuneCountInString(name) > domain.AccessKeyNameMaxLen {
		return "", nil, fmt.Errorf("%w: name must be 1-%d characters", domain.ErrAccessKeyInvalidInput, domain.AccessKeyNameMaxLen)
	}
	if rights != domain.AccessKeyRightsRead && rights != domain.AccessKeyRightsWrite {
		return "", nil, fmt.Errorf("%w: rights must be read or write", domain.ErrAccessKeyInvalidInput)
	}
	if spaceID == "" {
		return "", nil, fmt.Errorf("%w: spaceId is required", domain.ErrAccessKeyInvalidInput)
	}
	member, err := s.isMember(ctx, userID, spaceID)
	if err != nil {
		return "", nil, err
	}
	if !member {
		return "", nil, domain.ErrSpaceAccessDenied
	}
	if rights == domain.AccessKeyRightsRead {
		allowDestructive = false
	}

	secret := make([]byte, accessKeySecretBytes)
	if _, err := rand.Read(secret); err != nil {
		return "", nil, fmt.Errorf("generate access key: %w", err)
	}
	raw := domain.AccessKeyPrefix + base64.RawURLEncoding.EncodeToString(secret)
	key := &domain.AccessKey{
		ID:               uuid.New().String(),
		UserID:           userID,
		SpaceID:          spaceID,
		Name:             name,
		KeyHash:          HashAccessKey(raw),
		Rights:           rights,
		AllowDestructive: allowDestructive,
		CreatedAt:        s.now().Truncate(time.Second),
	}
	if err := s.repo.Create(ctx, key); err != nil {
		return "", nil, err
	}
	return raw, key, nil
}

// List returns the user's keys in all spaces, newest first.
func (s *AccessKeyService) List(ctx context.Context, userID string) ([]domain.AccessKey, error) {
	return s.repo.ListForUser(ctx, userID)
}

// Revoke revokes one of the user's keys, deletes its unfetched pairings and
// drops it from this instance's cache. Revoking a revoked key is a no-op.
// The caller closes the key's open WebSockets.
func (s *AccessKeyService) Revoke(ctx context.Context, userID, id string) error {
	key, err := s.repo.GetForUser(ctx, userID, id)
	if err != nil {
		return err
	}
	if _, err := s.repo.Revoke(ctx, userID, id, s.now()); err != nil {
		return err
	}
	s.evict(key.KeyHash, key.ID)
	if err := s.repo.DeleteUnconsumedPairings(ctx, id); err != nil {
		return err
	}
	return nil
}

func (s *AccessKeyService) evict(hash, id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.cache, hash)
	delete(s.lastUsed, id)
}

// Authenticate resolves a key string to a live key whose owner is still an
// accepted member of its space. Any refusal is ErrAccessKeyInvalid; other
// errors are infrastructure failures.
func (s *AccessKeyService) Authenticate(ctx context.Context, raw string) (*domain.AccessKey, error) {
	if !accessKeyPattern.MatchString(raw) {
		return nil, domain.ErrAccessKeyInvalid
	}
	hash := HashAccessKey(raw)
	now := s.now()

	s.mu.Lock()
	entry, cached := s.cache[hash]
	if cached && now.After(entry.expires) {
		delete(s.cache, hash)
		cached = false
	}
	s.mu.Unlock()

	var key domain.AccessKey
	if cached {
		key = entry.key
	} else {
		stored, err := s.repo.GetByHash(ctx, hash)
		if errors.Is(err, domain.ErrAccessKeyNotFound) {
			return nil, domain.ErrAccessKeyInvalid
		}
		if err != nil {
			return nil, err
		}
		if stored.Revoked() {
			return nil, domain.ErrAccessKeyInvalid
		}
		member, err := s.isMember(ctx, stored.UserID, stored.SpaceID)
		if err != nil {
			return nil, err
		}
		if !member {
			return nil, domain.ErrAccessKeyInvalid
		}
		key = *stored
		s.mu.Lock()
		s.cache[hash] = accessKeyCacheEntry{key: key, expires: now.Add(accessKeyCacheTTL)}
		s.mu.Unlock()
	}

	s.markUsed(ctx, &key, now)
	return &key, nil
}

// markUsed writes last_used_at at most once per accessKeyUsedInterval per key.
func (s *AccessKeyService) markUsed(ctx context.Context, key *domain.AccessKey, now time.Time) {
	s.mu.Lock()
	last, ok := s.lastUsed[key.ID]
	if !ok && key.LastUsedAt != nil {
		last, ok = *key.LastUsedAt, true
	}
	due := !ok || now.Sub(last) >= accessKeyUsedInterval
	if due {
		s.lastUsed[key.ID] = now
	}
	s.mu.Unlock()
	if !due {
		return
	}
	at := now.Truncate(time.Second)
	if err := s.repo.MarkUsed(ctx, key.ID, at); err != nil {
		log.Warn().Err(err).Str("access_key_id", key.ID).Msg("Failed to record access key use")
		return
	}
	key.LastUsedAt = &at
}

// CreatePairing stores an encrypted pairing bundle for one of the user's
// live keys. It answers once, for AccessKeyPairingTTL.
func (s *AccessKeyService) CreatePairing(ctx context.Context, userID, lookupID, ciphertext, accessKeyID string) (time.Time, error) {
	if !lookupIDPattern.MatchString(lookupID) {
		return time.Time{}, fmt.Errorf("%w: lookupId must be 64 lowercase hex characters", domain.ErrAccessKeyInvalidInput)
	}
	if ciphertext == "" || len(ciphertext) > domain.AccessKeyPairingMaxCiphertext {
		return time.Time{}, fmt.Errorf("%w: ciphertext must be 1-%d bytes of base64", domain.ErrAccessKeyInvalidInput, domain.AccessKeyPairingMaxCiphertext)
	}
	if _, err := base64.StdEncoding.DecodeString(ciphertext); err != nil {
		return time.Time{}, fmt.Errorf("%w: ciphertext must be standard base64", domain.ErrAccessKeyInvalidInput)
	}
	key, err := s.repo.GetForUser(ctx, userID, strings.TrimSpace(accessKeyID))
	if err != nil {
		return time.Time{}, err
	}
	if key.Revoked() {
		return time.Time{}, domain.ErrAccessKeyNotFound
	}
	now := s.now()
	// Keep the table small without waiting for the sweeper.
	if _, err := s.repo.DeleteExpiredPairings(ctx, now); err != nil {
		log.Warn().Err(err).Msg("Failed to sweep expired access key pairings")
	}
	expiresAt := now.Add(domain.AccessKeyPairingTTL).Truncate(time.Second)
	if err := s.repo.CreatePairing(ctx, &domain.AccessKeyPairing{
		LookupHash:  HashAccessKey(lookupID),
		Ciphertext:  ciphertext,
		AccessKeyID: key.ID,
		UserID:      userID,
		ExpiresAt:   expiresAt,
	}); err != nil {
		return time.Time{}, err
	}
	return expiresAt, nil
}

// ConsumePairing returns a pairing's ciphertext once. Unknown, fetched and
// expired pairings are all ErrPairingNotFound.
func (s *AccessKeyService) ConsumePairing(ctx context.Context, lookupID string) (string, error) {
	if !lookupIDPattern.MatchString(lookupID) {
		return "", domain.ErrPairingNotFound
	}
	return s.repo.ConsumePairing(ctx, HashAccessKey(lookupID), s.now())
}

// SweepPairings deletes expired pairings and returns how many.
func (s *AccessKeyService) SweepPairings(ctx context.Context) (int64, error) {
	return s.repo.DeleteExpiredPairings(ctx, s.now())
}

// RunPairingSweeper deletes expired pairings every interval until ctx ends.
func (s *AccessKeyService) RunPairingSweeper(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if n, err := s.SweepPairings(ctx); err != nil {
				log.Warn().Err(err).Msg("Access key pairing sweep failed")
			} else if n > 0 {
				log.Debug().Int64("deleted", n).Msg("Deleted expired access key pairings")
			}
		}
	}
}
