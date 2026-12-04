-- +goose Up
-- billing_payments and billing_subscriptions mirror what the payment
-- providers report (pulled hourly from their APIs), so the admin revenue
-- page can chart history. Timestamps are 'YYYY-MM-DD HH:MM:SS' UTC text,
-- written by the ledger sync itself. Amounts are USD cents as the customer
-- paid them, tax included.
CREATE TABLE IF NOT EXISTS billing_payments (
    provider TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    subscription_id TEXT NOT NULL DEFAULT '',
    user_id TEXT,
    kind TEXT NOT NULL,
    billing_reason TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL,
    tax_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    paid_at TEXT NOT NULL,
    test_mode BOOLEAN NOT NULL DEFAULT 0,
    PRIMARY KEY (provider, provider_id)
);
CREATE INDEX IF NOT EXISTS idx_billing_payments_paid_at ON billing_payments(paid_at);

CREATE TABLE IF NOT EXISTS billing_subscriptions (
    provider TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    user_id TEXT,
    customer_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    interval TEXT NOT NULL,
    interval_count INTEGER NOT NULL DEFAULT 1,
    price_cents INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    canceled_at TEXT,
    ended_at TEXT,
    current_period_end TEXT,
    test_mode BOOLEAN NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (provider, provider_id)
);

-- +goose Down
DROP TABLE IF EXISTS billing_subscriptions;
DROP TABLE IF EXISTS billing_payments;
