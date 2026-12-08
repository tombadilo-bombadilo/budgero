package email

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"budgero-server/internal/changelog"

	"github.com/rs/zerolog/log"
)

// The release email announces a new version to every user who has product
// update emails on. Content comes from the changelog embedded in the binary
// (internal/changelog), so a server can only announce versions it ships.
// Each user gets each version at most once (sent_emails key ReleaseKey).

// ChangelogURL is where the email's button points.
const ChangelogURL = "https://budgero.app/changelog"

var (
	// ErrUnknownVersion means the embedded changelog has no such version.
	ErrUnknownVersion = errors.New("unknown changelog version")
	// ErrBroadcastRunning means a release broadcast is already in progress.
	ErrBroadcastRunning = errors.New("a release broadcast is already running")
)

// ReleaseKey is the sent_emails dedup key for a version, e.g. "release_v1.25.0".
func ReleaseKey(version string) string {
	return TemplateRelease + "_" + changelog.NormalizeVersion(version)
}

type releaseView struct {
	Number           string // "1.25.0"
	Date             string
	Summary          string
	Groups           []releaseGroup
	Acknowledgements []releaseAck
	ChangelogURL     string
}

type releaseGroup struct {
	Label string
	Items []changelog.Item
}

type releaseAck struct {
	Sep            string // ", " / " and " before every name but the first
	GithubUsername string
	URL            string
	Contribution   string
}

var releaseGroupOrder = []struct{ Type, Label string }{
	{changelog.TypeNew, "New"},
	{changelog.TypeImproved, "Improved"},
	{changelog.TypeFixed, "Fixed"},
	{changelog.TypeDeprecated, "Removed"},
}

func newReleaseView(entry *changelog.Entry) *releaseView {
	v := &releaseView{
		Number:       strings.TrimPrefix(entry.Version, "v"),
		Date:         entry.Date,
		Summary:      entry.Summary,
		ChangelogURL: ChangelogURL,
	}
	for _, g := range releaseGroupOrder {
		var items []changelog.Item
		for _, it := range entry.Items {
			if it.Type == g.Type {
				items = append(items, it)
			}
		}
		if len(items) > 0 {
			v.Groups = append(v.Groups, releaseGroup{Label: g.Label, Items: items})
		}
	}
	n := len(entry.Acknowledgements)
	for i, a := range entry.Acknowledgements {
		sep := ", "
		switch i {
		case 0:
			sep = ""
		case n - 1:
			sep = " and "
		}
		v.Acknowledgements = append(v.Acknowledgements, releaseAck{
			Sep:            sep,
			GithubUsername: a.GithubUsername,
			URL:            fmt.Sprintf("https://github.com/tombadilo-bombadilo/budgero/pull/%d", a.PullRequest),
			Contribution:   a.Contribution,
		})
	}
	return v
}

// ReleaseSubject is the default subject: the version plus the titles of the
// headline items (New first, then Improved, then Fixed), at most two.
func ReleaseSubject(entry *changelog.Entry) string {
	number := strings.TrimPrefix(entry.Version, "v")
	var titles []string
	for _, g := range releaseGroupOrder {
		for _, it := range entry.Items {
			if it.Type == g.Type && len(titles) < 2 {
				titles = append(titles, it.Title)
			}
		}
		if len(titles) > 0 {
			break
		}
	}
	if len(titles) == 0 {
		return "Budgero " + number + " is out"
	}
	subject := "Budgero " + number + ": " + strings.Join(titles, ", ")
	if len(entry.Items) > len(titles) {
		subject += " and more"
	}
	return subject
}

// UnsubscribeURL is the one-click link for a token.
func (s *Service) UnsubscribeURL(token string) string {
	return s.appURL() + "/api/v1/email/unsubscribe/" + token
}

func (s *Service) appURL() string {
	u := strings.TrimRight(s.cfg.Email.AppURL, "/")
	if u == "" {
		u = "https://my.budgero.app"
	}
	return u
}

// RenderRelease renders the release email for one recipient. subject may be
// empty for the default. token is the recipient's unsubscribe token.
func (s *Service) RenderRelease(entry *changelog.Entry, to, firstName, subject, token string) (Message, error) {
	data := s.buildData(TemplateRelease, firstName)
	data.Subject = strings.TrimSpace(subject)
	if data.Subject == "" {
		data.Subject = ReleaseSubject(entry)
	}
	data.Release = newReleaseView(entry)
	data.UnsubscribeURL = s.UnsubscribeURL(token)
	body, err := s.renderHTML(TemplateRelease, &data)
	if err != nil {
		return Message{}, err
	}
	// RFC 8058 one-click unsubscribe: mail apps POST
	// "List-Unsubscribe=One-Click" to the https URL.
	mailto := s.cfg.Email.ReplyTo
	if mailto == "" {
		mailto = "hello@budgero.app"
	}
	return Message{
		To:       to,
		Subject:  data.Subject,
		HTMLBody: body,
		ReplyTo:  s.cfg.Email.ReplyTo,
		Headers: map[string]string{
			"List-Unsubscribe":      fmt.Sprintf("<%s>, <mailto:%s?subject=unsubscribe>", data.UnsubscribeURL, mailto),
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		},
	}, nil
}

// ReleaseBroadcastStatus is the preview shown in the admin UI before sending.
type ReleaseBroadcastStatus struct {
	Version     string      `json:"version"`
	Versions    []string    `json:"versions"`
	Subject     string      `json:"subject"`
	Eligible    int         `json:"eligible"`
	AlreadySent int         `json:"alreadySent"`
	OptedOut    int         `json:"optedOut"`
	DryRun      bool        `json:"dryRun"`
	Run         *ReleaseRun `json:"run,omitempty"`
}

// ReleaseRun reports the progress of a release broadcast.
type ReleaseRun struct {
	Version    string     `json:"version"`
	Running    bool       `json:"running"`
	Eligible   int        `json:"eligible"`
	Sent       int        `json:"sent"`
	Skipped    int        `json:"skipped"`
	Failed     int        `json:"failed"`
	DryRun     bool       `json:"dryRun"`
	StartedAt  time.Time  `json:"startedAt"`
	FinishedAt *time.Time `json:"finishedAt,omitempty"`
	Error      string     `json:"error,omitempty"`
}

// ReleaseVersions lists the versions the admin can pick, newest first.
func ReleaseVersions() []string {
	all, _ := changelog.Entries()
	out := make([]string, 0, len(all))
	for _, e := range all {
		out = append(out, e.Version)
	}
	return out
}

// ResolveRelease returns the entry for version, or the latest one when
// version is empty.
func ResolveRelease(version string) (changelog.Entry, error) {
	if strings.TrimSpace(version) == "" {
		if e, ok := changelog.Latest(); ok {
			return e, nil
		}
		return changelog.Entry{}, ErrUnknownVersion
	}
	e, ok := changelog.Find(version)
	if !ok {
		return changelog.Entry{}, ErrUnknownVersion
	}
	return e, nil
}

// GetReleaseBroadcastStatus counts recipients for a version without sending.
func (s *Service) GetReleaseBroadcastStatus(ctx context.Context, version string) (ReleaseBroadcastStatus, error) {
	entry, err := ResolveRelease(version)
	if err != nil {
		return ReleaseBroadcastStatus{}, err
	}
	key := ReleaseKey(entry.Version)
	candidates, err := s.store.ReleaseBroadcastCandidates(ctx, key)
	if err != nil {
		return ReleaseBroadcastStatus{}, err
	}
	alreadySent, err := s.store.CountSent(ctx, key)
	if err != nil {
		return ReleaseBroadcastStatus{}, err
	}
	optedOut, err := s.store.CountProductUpdatesOptedOut(ctx)
	if err != nil {
		return ReleaseBroadcastStatus{}, err
	}
	status := ReleaseBroadcastStatus{
		Version:     entry.Version,
		Versions:    ReleaseVersions(),
		Subject:     ReleaseSubject(&entry),
		Eligible:    len(candidates),
		AlreadySent: alreadySent,
		OptedOut:    optedOut,
		DryRun:      s.cfg.Email.DryRun,
	}
	if run := s.ReleaseRunStatus(); run != nil && run.Version == entry.Version {
		status.Run = run
	}
	return status, nil
}

// ReleaseRunStatus returns a copy of the current or last release run.
func (s *Service) ReleaseRunStatus() *ReleaseRun {
	s.releaseMu.Lock()
	defer s.releaseMu.Unlock()
	if s.releaseRun == nil {
		return nil
	}
	run := *s.releaseRun
	return &run
}

// SendReleaseTest sends the release email to one address (the admin) without
// dedup and without marking anything sent. The unsubscribe link is the
// admin's own. Returns the provider message id ("" in dry-run mode).
func (s *Service) SendReleaseTest(ctx context.Context, version, userID, to, firstName, subject string) (string, Message, error) {
	entry, err := ResolveRelease(version)
	if err != nil {
		return "", Message{}, err
	}
	token, err := s.store.UnsubscribeToken(ctx, userID, time.Now())
	if err != nil {
		return "", Message{}, fmt.Errorf("unsubscribe token: %w", err)
	}
	msg, err := s.RenderRelease(&entry, to, firstName, subject, token)
	if err != nil {
		return "", Message{}, err
	}
	if s.cfg.Email.DryRun {
		log.Info().Str("template", TemplateRelease).Str("user_id", userID).
			Str("subject", msg.Subject).Msg("email: DRY RUN test (not sent)")
		return "", msg, nil
	}
	id, err := s.send(ctx, msg)
	return id, msg, err
}

func (s *Service) send(ctx context.Context, msg Message) (string, error) {
	if ids, ok := s.sender.(IDSender); ok {
		return ids.SendWithID(ctx, msg)
	}
	return "", s.sender.Send(ctx, msg)
}

// StartReleaseBroadcast starts sending the release email for version in the
// background and returns the new run. Only one run at a time.
func (s *Service) StartReleaseBroadcast(version, subject string) (*ReleaseRun, error) {
	entry, err := ResolveRelease(version)
	if err != nil {
		return nil, err
	}
	s.releaseMu.Lock()
	if s.releaseRun != nil && s.releaseRun.Running {
		s.releaseMu.Unlock()
		return nil, ErrBroadcastRunning
	}
	s.releaseRun = &ReleaseRun{Version: entry.Version, Running: true, DryRun: s.cfg.Email.DryRun, StartedAt: time.Now().UTC()}
	run := *s.releaseRun
	s.releaseMu.Unlock()

	go func() {
		// Not tied to the admin's request: closing the tab must not stop it.
		// Dedup is per recipient, so a restart can simply send again.
		_, err := s.SendReleaseBroadcast(context.Background(), entry.Version, subject)
		if err != nil {
			log.Error().Err(err).Str("version", entry.Version).Msg("email: release broadcast stopped")
		}
	}()
	return &run, nil
}

// SendReleaseBroadcast sends the release email to every eligible user and
// blocks until done. Failures are logged and skipped; re-running resumes
// because delivered users are recorded in sent_emails.
func (s *Service) SendReleaseBroadcast(ctx context.Context, version, subject string) (ReleaseRun, error) {
	entry, err := ResolveRelease(version)
	if err != nil {
		return ReleaseRun{}, err
	}
	key := ReleaseKey(entry.Version)

	s.releaseMu.Lock()
	if s.releaseRun == nil || s.releaseRun.Version != entry.Version || !s.releaseRun.Running {
		s.releaseRun = &ReleaseRun{Version: entry.Version, Running: true, DryRun: s.cfg.Email.DryRun, StartedAt: time.Now().UTC()}
	}
	s.releaseMu.Unlock()
	update := func(f func(r *ReleaseRun)) {
		s.releaseMu.Lock()
		f(s.releaseRun)
		s.releaseMu.Unlock()
	}
	finish := func(err error) ReleaseRun {
		var out ReleaseRun
		update(func(r *ReleaseRun) {
			now := time.Now().UTC()
			r.Running, r.FinishedAt = false, &now
			if err != nil {
				r.Error = err.Error()
			}
			out = *r
		})
		return out
	}

	candidates, err := s.store.ReleaseBroadcastCandidates(ctx, key)
	if err != nil {
		return finish(err), err
	}
	update(func(r *ReleaseRun) { r.Eligible = len(candidates) })

	for i, c := range candidates {
		if err := ctx.Err(); err != nil {
			return finish(err), err
		}
		if i > 0 {
			time.Sleep(sendPacing)
		}
		sent, err := s.sendReleaseOnce(ctx, &entry, c, key, subject)
		switch {
		case err != nil:
			update(func(r *ReleaseRun) { r.Failed++ })
			log.Error().Err(err).Str("user_id", c.UserID).Str("key", key).
				Msg("email: release broadcast send failed")
		case sent:
			update(func(r *ReleaseRun) { r.Sent++ })
		default:
			update(func(r *ReleaseRun) { r.Skipped++ })
		}
	}

	out := finish(nil)
	log.Info().Str("key", key).Int("eligible", out.Eligible).Int("sent", out.Sent).
		Int("skipped", out.Skipped).Int("failed", out.Failed).Bool("dry_run", out.DryRun).
		Msg("email: release broadcast complete")
	return out, nil
}

// sendReleaseOnce sends one recipient's release email unless it was already
// sent or the user opted out since the candidate list was read.
func (s *Service) sendReleaseOnce(ctx context.Context, entry *changelog.Entry, c Candidate, key, subject string) (bool, error) {
	alreadySent, err := s.store.HasSent(ctx, c.UserID, key)
	if err != nil {
		return false, fmt.Errorf("check sent_emails: %w", err)
	}
	if alreadySent {
		return false, nil
	}
	optedOut, err := s.store.ProductUpdatesOptedOut(ctx, c.UserID)
	if err != nil {
		return false, fmt.Errorf("check opt-out: %w", err)
	}
	if optedOut {
		return false, nil
	}
	token, err := s.store.UnsubscribeToken(ctx, c.UserID, time.Now())
	if err != nil {
		return false, fmt.Errorf("unsubscribe token: %w", err)
	}
	msg, err := s.RenderRelease(entry, c.Email, c.FirstName, subject, token)
	if err != nil {
		return false, fmt.Errorf("render release: %w", err)
	}
	if s.cfg.Email.DryRun {
		// Not recorded in sent_emails, so the real run later still sends.
		log.Info().Str("template", TemplateRelease).Str("user_id", c.UserID).
			Str("subject", msg.Subject).Msg("email: DRY RUN (not sent)")
		return true, nil
	}
	if err := s.sender.Send(ctx, msg); err != nil {
		return false, fmt.Errorf("send release: %w", err)
	}
	if err := s.store.MarkSent(ctx, c.UserID, key, time.Now().UTC()); err != nil {
		log.Error().Err(err).Str("user_id", c.UserID).Str("template", key).
			Msg("email: failed to record sent_emails row after successful send")
	}
	return true, nil
}
