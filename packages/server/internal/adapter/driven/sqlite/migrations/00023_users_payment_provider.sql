-- +goose Up
-- payment_provider names the billing provider that owns the user's
-- subscription_id/customer_id: 'lemonsqueezy' or 'paddle'. Empty means the
-- user never had a provider subscription. Lemon Squeezy stops processing on
-- 2027-03-31; until then both providers run side by side and every
-- subscription call is routed by this column.
ALTER TABLE users ADD COLUMN payment_provider TEXT NOT NULL DEFAULT '';
UPDATE users SET payment_provider = 'lemonsqueezy'
WHERE subscription_id IS NOT NULL AND subscription_id <> '';

-- +goose Down
ALTER TABLE users DROP COLUMN payment_provider;
