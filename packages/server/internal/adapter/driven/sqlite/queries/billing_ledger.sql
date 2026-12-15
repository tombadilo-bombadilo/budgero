-- name: UpsertBillingPayment :exec
INSERT INTO billing_payments (
    provider, provider_id, subscription_id, user_id, kind, billing_reason,
    amount_cents, tax_cents, currency, paid_at, test_mode
) VALUES (
    sqlc.arg(provider), sqlc.arg(provider_id), sqlc.arg(subscription_id), sqlc.narg(user_id),
    sqlc.arg(kind), sqlc.arg(billing_reason), sqlc.arg(amount_cents), sqlc.arg(tax_cents),
    sqlc.arg(currency), sqlc.arg(paid_at), sqlc.arg(test_mode)
)
ON CONFLICT (provider, provider_id) DO UPDATE SET
    subscription_id = excluded.subscription_id,
    user_id = COALESCE(excluded.user_id, billing_payments.user_id),
    kind = excluded.kind,
    billing_reason = excluded.billing_reason,
    amount_cents = excluded.amount_cents,
    tax_cents = excluded.tax_cents,
    currency = excluded.currency,
    paid_at = excluded.paid_at,
    test_mode = excluded.test_mode;

-- name: UpsertBillingSubscription :exec
INSERT INTO billing_subscriptions (
    provider, provider_id, user_id, customer_id, status, interval, interval_count,
    price_cents, started_at, canceled_at, ended_at, current_period_end, test_mode, updated_at
) VALUES (
    sqlc.arg(provider), sqlc.arg(provider_id), sqlc.narg(user_id), sqlc.arg(customer_id),
    sqlc.arg(status), sqlc.arg(interval), sqlc.arg(interval_count), sqlc.arg(price_cents),
    sqlc.arg(started_at), sqlc.narg(canceled_at), sqlc.narg(ended_at),
    sqlc.narg(current_period_end), sqlc.arg(test_mode), sqlc.arg(updated_at)
)
ON CONFLICT (provider, provider_id) DO UPDATE SET
    user_id = COALESCE(excluded.user_id, billing_subscriptions.user_id),
    customer_id = excluded.customer_id,
    status = excluded.status,
    interval = excluded.interval,
    interval_count = excluded.interval_count,
    price_cents = excluded.price_cents,
    started_at = excluded.started_at,
    canceled_at = excluded.canceled_at,
    ended_at = excluded.ended_at,
    current_period_end = excluded.current_period_end,
    test_mode = excluded.test_mode,
    updated_at = excluded.updated_at;

-- name: ListBillingPayments :many
SELECT provider, provider_id, subscription_id, user_id, kind, billing_reason,
       amount_cents, tax_cents, currency, paid_at, test_mode
FROM billing_payments
ORDER BY paid_at;

-- name: ListBillingSubscriptions :many
SELECT provider, provider_id, user_id, customer_id, status, interval, interval_count,
       price_cents, started_at, canceled_at, ended_at, current_period_end, test_mode, updated_at
FROM billing_subscriptions
ORDER BY started_at;

-- name: ListRevenueUsers :many
-- Every non-placeholder account with its raw (Go time.String) dates; the
-- revenue code parses them, since SQLite date functions can't.
SELECT id, name, email,
       CAST(COALESCE(created_at, '') AS TEXT) AS created_at_raw,
       CAST(COALESCE(subscribed_at, '') AS TEXT) AS subscribed_at_raw,
       COALESCE(subscription_id, '') AS subscription_id,
       COALESCE(customer_id, '') AS customer_id,
       payment_provider, is_blocked
FROM users
WHERE email NOT LIKE '%@clerk.user';

-- name: ClaimSubscriptionStart :execrows
-- Records that a subscription's start was tracked; 0 rows means it was
-- recorded before.
INSERT OR IGNORE INTO subscription_starts (provider, subscription_id, created_at) VALUES (?, ?, ?);
