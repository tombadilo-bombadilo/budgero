-- +goose Up
-- Self-host login tokens carry the credential's token version. Every password
-- change bumps it, so tokens issued before the change stop working (other
-- devices are signed out). Existing tokens carry no version (0) and stay
-- valid until the next password change or their expiry.
ALTER TABLE local_credentials ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE local_credentials DROP COLUMN token_version;
