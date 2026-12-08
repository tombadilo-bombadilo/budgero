package domain

import (
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// FeedbackCategory is the bucket the user picked in the in-app form.
// Validated at the service layer; anything else is rejected with 400.
type FeedbackCategory string

// Known feedback categories. Bug, idea and praise come from the in-app
// form; cancellation rows are written by the server after a successful
// subscription cancel and can't be submitted through POST /feedback.
const (
	FeedbackCategoryBug          FeedbackCategory = "bug"
	FeedbackCategoryIdea         FeedbackCategory = "idea"
	FeedbackCategoryPraise       FeedbackCategory = "praise"
	FeedbackCategoryCancellation FeedbackCategory = "cancellation"
)

// IsValid returns true if the category is one of the known buckets.
func (c FeedbackCategory) IsValid() bool {
	return c.IsUserSubmittable() || c == FeedbackCategoryCancellation
}

// IsUserSubmittable returns true for the categories a user may pick in the
// feedback form. Cancellation is server-only.
func (c FeedbackCategory) IsUserSubmittable() bool {
	switch c {
	case FeedbackCategoryBug, FeedbackCategoryIdea, FeedbackCategoryPraise:
		return true
	case FeedbackCategoryCancellation:
		return false
	}
	return false
}

// CancelReasons are the options of the app's cancel dialog
// (CANCEL_REASON_OPTIONS in subscription.constants.ts).
var CancelReasons = []string{
	"too_expensive",
	"missing_features",
	"bugs_or_performance",
	"switching_apps",
	"other",
}

// CancelReasonNotGiven is stored when a client sent no reason (old apps
// post the cancel without a body).
const CancelReasonNotGiven = "not_given"

// MaxCancelNoteLen caps the cancellation note, in characters.
const MaxCancelNoteLen = 2000

var cancelReasonPattern = regexp.MustCompile(`^[a-z_]{1,40}$`)

// NormalizeCancelReason keeps a known reason, keeps an unknown one that
// looks like an option value (a newer app may add options), turns anything
// else into "other", and an empty one into CancelReasonNotGiven.
func NormalizeCancelReason(reason string) string {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return CancelReasonNotGiven
	}
	for _, r := range CancelReasons {
		if reason == r {
			return r
		}
	}
	if cancelReasonPattern.MatchString(reason) {
		return reason
	}
	return "other"
}

// NormalizeCancelNote trims the note and caps it at MaxCancelNoteLen characters.
func NormalizeCancelNote(note string) string {
	note = strings.TrimSpace(note)
	if utf8.RuneCountInString(note) <= MaxCancelNoteLen {
		return note
	}
	return strings.TrimSpace(string([]rune(note)[:MaxCancelNoteLen]))
}

// CancellationFeedbackBody is the user_feedback body for a cancellation:
// "reason: <reason>", then the note (if any) on the following lines.
func CancellationFeedbackBody(reason, note string) string {
	body := "reason: " + reason
	if note != "" {
		body += "\n\n" + note
	}
	return body
}

// Feedback is one submission from the in-app feedback widget.
// The user is always authenticated — email/name are joined from users
// when needed, not duplicated here. ContactBack is the user's opt-in for
// the team to follow up; the UI surfaces it for bug/idea only.
type Feedback struct {
	ID          string           `json:"id"`
	UserID      string           `json:"user_id"`
	Category    FeedbackCategory `json:"category"`
	Body        string           `json:"body"`
	ContactBack bool             `json:"contact_back"`
	ScreenPath  string           `json:"screen_path"`
	AppVersion  string           `json:"app_version"`
	UserAgent   string           `json:"user_agent"`
	CreatedAt   time.Time        `json:"created_at"`
}
