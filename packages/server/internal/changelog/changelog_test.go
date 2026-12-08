package changelog_test

import (
	"os"
	"strings"
	"testing"

	"budgero-server/internal/changelog"
)

func TestEmbeddedChangelogParses(t *testing.T) {
	all, err := changelog.Entries()
	if err != nil {
		t.Fatal(err)
	}
	if len(all) == 0 {
		t.Fatal("no changelog entries")
	}
	latest := 0
	for _, e := range all {
		if e.Version == "" || e.Summary == "" || len(e.Items) == 0 {
			t.Errorf("incomplete entry %+v", e)
		}
		if e.IsLatest {
			latest++
		}
		for _, it := range e.Items {
			if it.Type == "coming-soon" {
				t.Errorf("%s: coming-soon items must not be embedded", e.Version)
			}
		}
	}
	if latest != 1 {
		t.Errorf("%d entries marked isLatest, want 1", latest)
	}
}

func TestBuildVersionHasAnEntry(t *testing.T) {
	// The release commit bumps version.txt and the changelog together, so the
	// binary's own version must be in its embedded changelog.
	raw, err := os.ReadFile("../appmeta/version.txt")
	if err != nil {
		t.Fatal(err)
	}
	v := strings.TrimSpace(string(raw))
	if _, ok := changelog.Find(v); !ok {
		t.Fatalf("embedded changelog has no entry for build version %s; regenerate it", v)
	}
}

func TestFindNormalizesVersion(t *testing.T) {
	latest, ok := changelog.Latest()
	if !ok {
		t.Fatal("no latest entry")
	}
	bare := latest.Version[1:]
	if e, ok := changelog.Find(bare); !ok || e.Version != latest.Version {
		t.Fatalf("Find(%q) = %v, %v", bare, e.Version, ok)
	}
	if _, ok := changelog.Find("v0.0.0-nope"); ok {
		t.Fatal("unknown version found")
	}
}
