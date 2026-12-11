-- +goose Up
-- Product update emails (the "new version" announcement) are the first
-- emails a user can opt out of. Default on, also for existing users. Users
-- without a user_preferences row get the domain defaults, which are on too.
ALTER TABLE user_preferences ADD COLUMN product_update_emails BOOLEAN NOT NULL DEFAULT 1;

-- One unsubscribe token per user, created on the first opt-out email. The
-- token in the link is the credential (no login), and it keeps working so an
-- old email can always unsubscribe.
CREATE TABLE IF NOT EXISTS email_unsubscribe_tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE,
    created_at DATETIME NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE
);

-- +goose Down
DROP TABLE IF EXISTS email_unsubscribe_tokens;
ALTER TABLE user_preferences DROP COLUMN product_update_emails;
