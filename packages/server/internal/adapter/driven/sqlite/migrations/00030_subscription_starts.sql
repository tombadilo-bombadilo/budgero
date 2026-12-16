-- +goose Up
-- One row per provider subscription whose subscription_started analytics
-- event was sent. Webhooks arrive in any order and are retried, so the
-- event is sent only by whoever inserts the row.
CREATE TABLE IF NOT EXISTS subscription_starts (
    provider TEXT NOT NULL,
    subscription_id TEXT NOT NULL,
    created_at DATETIME NOT NULL,
    PRIMARY KEY (provider, subscription_id)
);

-- Subscriptions that exist already have started.
INSERT OR IGNORE INTO subscription_starts (provider, subscription_id, created_at)
SELECT payment_provider, subscription_id, CURRENT_TIMESTAMP FROM users
WHERE subscription_id IS NOT NULL AND subscription_id <> '' AND payment_provider <> '';

-- +goose Down
DROP TABLE IF EXISTS subscription_starts;
