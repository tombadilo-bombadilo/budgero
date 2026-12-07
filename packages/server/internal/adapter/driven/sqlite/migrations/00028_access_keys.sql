-- +goose Up
-- Access keys let a headless client (CLI, MCP server) act for one user in
-- one space without a login session. Only the SHA-256 of the key string is
-- stored; the key itself is shown once, when it is created.
CREATE TABLE IF NOT EXISTS access_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    space_id TEXT NOT NULL,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE CHECK (length(key_hash) = 64),
    rights TEXT NOT NULL CHECK (rights IN ('read', 'write')),
    allow_destructive BOOLEAN NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL,
    last_used_at DATETIME DEFAULT NULL,
    revoked_at DATETIME DEFAULT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY (space_id) REFERENCES budget_spaces(space_id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_access_keys_user ON access_keys(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_access_keys_space ON access_keys(space_id);

-- A pairing hands an encrypted bundle (access key + space key, encrypted on
-- the device with a key derived from a one-time code) to the CLI. The server
-- only sees the SHA-256 of the lookup id and the ciphertext. Rows answer once
-- and expire after 10 minutes (expires_at: unix seconds).
CREATE TABLE IF NOT EXISTS access_key_pairings (
    lookup_hash TEXT PRIMARY KEY CHECK (length(lookup_hash) = 64),
    ciphertext TEXT NOT NULL,
    access_key_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed BOOLEAN NOT NULL DEFAULT 0,
    FOREIGN KEY (access_key_id) REFERENCES access_keys(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_access_key_pairings_expires ON access_key_pairings(expires_at);
CREATE INDEX IF NOT EXISTS idx_access_key_pairings_key ON access_key_pairings(access_key_id);

-- +goose Down
DROP INDEX IF EXISTS idx_access_key_pairings_key;
DROP INDEX IF EXISTS idx_access_key_pairings_expires;
DROP TABLE IF EXISTS access_key_pairings;
DROP INDEX IF EXISTS idx_access_keys_space;
DROP INDEX IF EXISTS idx_access_keys_user;
DROP TABLE IF EXISTS access_keys;
