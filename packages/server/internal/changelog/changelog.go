// Package changelog exposes the user-facing changelog to the server.
//
// changelog.json is generated from docs/changelog/changelog-data.ts by
// scripts/changelog-json.mjs and committed; CI fails when it is stale. The
// release commit that bumps the version also regenerates it, so a binary
// always carries the changelog entry of its own version.
package changelog

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
)

//go:embed changelog.json
var raw []byte

// Item types used in the changelog.
const (
	TypeNew        = "new"
	TypeImproved   = "improved"
	TypeFixed      = "fixed"
	TypeDeprecated = "deprecated"
)

// Item is one changelog line.
type Item struct {
	Type        string `json:"type"`
	Title       string `json:"title"`
	Description string `json:"description"`
}

// Acknowledgement credits an outside contributor.
type Acknowledgement struct {
	GithubUsername string `json:"githubUsername"`
	PullRequest    int    `json:"pullRequest"`
	Contribution   string `json:"contribution"`
}

// Entry is one released version.
type Entry struct {
	Version          string            `json:"version"`
	Date             string            `json:"date"`
	Summary          string            `json:"summary"`
	IsLatest         bool              `json:"isLatest"`
	Items            []Item            `json:"items"`
	Acknowledgements []Acknowledgement `json:"acknowledgements"`
}

var (
	loadOnce sync.Once
	entries  []Entry
	loadErr  error
)

// Entries returns every changelog entry, newest first.
func Entries() ([]Entry, error) {
	loadOnce.Do(func() {
		if err := json.Unmarshal(raw, &entries); err != nil {
			loadErr = fmt.Errorf("parse embedded changelog: %w", err)
		}
	})
	return entries, loadErr
}

// NormalizeVersion turns "1.25.0" or " v1.25.0 " into "v1.25.0".
func NormalizeVersion(version string) string {
	v := strings.TrimSpace(version)
	if v == "" {
		return ""
	}
	if !strings.HasPrefix(v, "v") {
		v = "v" + v
	}
	return v
}

// Find returns the entry for a version ("v1.25.0" or "1.25.0").
func Find(version string) (Entry, bool) {
	all, err := Entries()
	if err != nil {
		return Entry{}, false
	}
	v := NormalizeVersion(version)
	for _, e := range all {
		if e.Version == v {
			return e, true
		}
	}
	return Entry{}, false
}

// Latest returns the entry marked isLatest, or the first entry.
func Latest() (Entry, bool) {
	all, err := Entries()
	if err != nil || len(all) == 0 {
		return Entry{}, false
	}
	for _, e := range all {
		if e.IsLatest {
			return e, true
		}
	}
	return all[0], true
}
