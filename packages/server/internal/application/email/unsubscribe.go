package email

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// One-click unsubscribe for opt-out emails (today only the release email).
// Each user has one random token (email_unsubscribe_tokens); the link is
// <AppURL>/api/v1/email/unsubscribe/<token>. Tokens don't expire, so an old
// email can always unsubscribe. The opt-out itself is the user preference
// product_update_emails, which the app's settings also change.

// ErrUnsubscribeNotFound means the token isn't in email_unsubscribe_tokens.
var ErrUnsubscribeNotFound = errors.New("unsubscribe link not found")

// UnsubscribeToken returns the user's token, creating it on first use.
func (s *Store) UnsubscribeToken(ctx context.Context, userID string, now time.Time) (string, error) {
	var token string
	err := s.db.QueryRowContext(ctx,
		`SELECT token FROM email_unsubscribe_tokens WHERE user_id = ?`, userID).Scan(&token)
	if err == nil {
		return token, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	token, err = newAnswerToken()
	if err != nil {
		return "", err
	}
	// Two sends racing for the same user keep whichever token landed first.
	if _, err = s.db.ExecContext(ctx,
		`INSERT OR IGNORE INTO email_unsubscribe_tokens (token, user_id, created_at) VALUES (?, ?, ?)`,
		token, userID, now.UTC()); err != nil {
		return "", err
	}
	err = s.db.QueryRowContext(ctx,
		`SELECT token FROM email_unsubscribe_tokens WHERE user_id = ?`, userID).Scan(&token)
	return token, err
}

// LookupUnsubscribe returns the user a token belongs to.
func (s *Store) LookupUnsubscribe(ctx context.Context, token string) (string, error) {
	var userID string
	err := s.db.QueryRowContext(ctx,
		`SELECT user_id FROM email_unsubscribe_tokens WHERE token = ?`, token).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrUnsubscribeNotFound
	}
	return userID, err
}

// ProductUpdatesOptedOut reports whether the user turned product update
// emails off. No preferences row means the default, which is on.
func (s *Store) ProductUpdatesOptedOut(ctx context.Context, userID string) (bool, error) {
	var on bool
	err := s.db.QueryRowContext(ctx,
		`SELECT product_update_emails FROM user_preferences WHERE user_id = ?`, userID).Scan(&on)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return !on, nil
}

// CountProductUpdatesOptedOut counts users who turned product update emails off.
func (s *Store) CountProductUpdatesOptedOut(ctx context.Context) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM user_preferences WHERE product_update_emails = 0`).Scan(&n)
	return n, err
}
