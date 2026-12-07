package domain

import (
	"errors"
	"time"
)

// AccessKeyPrefix starts every access key string. A bearer credential with
// this prefix is an access key, never a session token.
const AccessKeyPrefix = "bgk_"

// Access key rights.
const (
	AccessKeyRightsRead  = "read"
	AccessKeyRightsWrite = "write"
)

// AccessKeyNameMaxLen is the longest key name, in characters.
const AccessKeyNameMaxLen = 60

// AccessKeyPairingTTL is how long an uploaded pairing bundle can be fetched.
const AccessKeyPairingTTL = 10 * time.Minute

// AccessKeyPairingMaxCiphertext caps the base64 ciphertext of a pairing bundle.
const AccessKeyPairingMaxCiphertext = 8 << 10

// AccessKey lets a headless client act for one user in one space. The key
// string itself is never stored, only its SHA-256.
type AccessKey struct {
	ID               string     `json:"id"`
	UserID           string     `json:"-"`
	SpaceID          string     `json:"spaceId"`
	Name             string     `json:"name"`
	KeyHash          string     `json:"-"`
	Rights           string     `json:"rights"`
	AllowDestructive bool       `json:"allowDestructive"`
	CreatedAt        time.Time  `json:"createdAt"`
	LastUsedAt       *time.Time `json:"lastUsedAt"`
	RevokedAt        *time.Time `json:"revokedAt"`
}

// CanWrite reports whether the key may change data.
func (k *AccessKey) CanWrite() bool { return k != nil && k.Rights == AccessKeyRightsWrite }

// Revoked reports whether the key has been revoked.
func (k *AccessKey) Revoked() bool { return k != nil && k.RevokedAt != nil }

// AccessKeyPairing is an encrypted bundle waiting for the CLI to fetch it.
type AccessKeyPairing struct {
	LookupHash  string
	Ciphertext  string
	AccessKeyID string
	UserID      string
	ExpiresAt   time.Time
}

// Access key errors.
var (
	ErrAccessKeyNotFound     = errors.New("access key not found")
	ErrAccessKeyInvalid      = errors.New("invalid access key")
	ErrAccessKeyInvalidInput = errors.New("invalid access key request")
	ErrPairingNotFound       = errors.New("pairing not found")
	ErrPairingExists         = errors.New("pairing already exists")
)
