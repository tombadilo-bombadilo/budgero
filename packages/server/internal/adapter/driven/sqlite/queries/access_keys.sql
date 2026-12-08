-- name: InsertAccessKey :exec
INSERT INTO access_keys (
    id, user_id, space_id, name, key_hash, rights, allow_destructive, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?);

-- name: ListAccessKeysForUser :many
SELECT * FROM access_keys
WHERE user_id = ?
ORDER BY created_at DESC, id DESC;

-- name: GetAccessKeyForUser :one
SELECT * FROM access_keys WHERE id = ? AND user_id = ?;

-- name: GetAccessKeyByHash :one
SELECT * FROM access_keys WHERE key_hash = ?;

-- name: RevokeAccessKey :execrows
UPDATE access_keys SET revoked_at = ?
WHERE id = ? AND user_id = ? AND revoked_at IS NULL;

-- name: MarkAccessKeyUsed :exec
UPDATE access_keys SET last_used_at = ? WHERE id = ?;

-- name: InsertAccessKeyPairing :exec
INSERT INTO access_key_pairings (
    lookup_hash, ciphertext, access_key_id, user_id, expires_at, consumed
) VALUES (?, ?, ?, ?, ?, 0);

-- name: ConsumeAccessKeyPairing :one
UPDATE access_key_pairings SET consumed = 1
WHERE lookup_hash = ? AND consumed = 0 AND expires_at > ?
RETURNING ciphertext;

-- name: ClearAccessKeyPairingCiphertext :exec
UPDATE access_key_pairings SET ciphertext = '' WHERE lookup_hash = ?;

-- name: DeleteUnconsumedAccessKeyPairings :exec
DELETE FROM access_key_pairings WHERE access_key_id = ? AND consumed = 0;

-- name: DeleteExpiredAccessKeyPairings :execrows
DELETE FROM access_key_pairings WHERE expires_at <= ?;
