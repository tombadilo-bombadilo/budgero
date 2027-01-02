package handler_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	appmw "budgero-server/internal/adapter/driving/http/middleware"
	"budgero-server/internal/testkit"
)

const staleTestSession = "page-load_old-tab-0001"

// staleFixture has a full snapshot at log position 40 and a log up to 42.
func staleFixture(t *testing.T) *historyFixture {
	t.Helper()
	f := newHistoryFixture(t, historyOptions{keep: 10, days: 7})
	for v := int64(1); v <= 42; v++ {
		testkit.SeedMutation(t, f.tc.Queries, f.spaceID, f.ownerID, v, "x")
	}
	f.upload([]byte("full"), 0, 40, nil)
	return f
}

func (f *historyFixture) outOfBand(session, base, position string) *httptest.ResponseRecorder {
	h := map[string]string{"X-Mutation-Version": position, "X-Out-Of-Band": "1"}
	if base != "" {
		h["X-Database-Version"] = base
	}
	if session != "" {
		h[appmw.HeaderClientSession] = session
	}
	return f.do(http.MethodPost, "/api/v1/database/blob?space_id="+f.spaceID, f.ownerID, []byte("old copy"), h)
}

func (f *historyFixture) state(session string) *httptest.ResponseRecorder {
	h := map[string]string{}
	if session != "" {
		h[appmw.HeaderClientSession] = session
	}
	return f.do(http.MethodGet, "/api/v1/database/state?space_id="+f.spaceID, f.ownerID, nil, h)
}

func (f *historyFixture) requireStored(t *testing.T, want string) {
	t.Helper()
	rec := f.do(http.MethodGet, "/api/v1/database/blob?space_id="+f.spaceID, f.ownerID, nil, nil)
	if rec.Body.String() != want {
		t.Fatalf("stored snapshot = %q, want %q", rec.Body.String(), want)
	}
}

// What apps up to 1.30.1 do after a night asleep: upload the rate refresh,
// take the server version from the 409, upload again, then ask for the state.
func TestStaleOutOfBandUpload_RefusedOnEveryTry(t *testing.T) {
	f := staleFixture(t)
	for _, base := range []string{"0", "1", "1", ""} {
		rec := f.outOfBand(staleTestSession, base, "37")
		if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "mutation_version_regression") {
			t.Fatalf("base %q: status = %d body %s", base, rec.Code, rec.Body.String())
		}
	}
	f.requireStored(t, "full")
	if n := len(f.list(f.ownerID).Entries); n != 0 {
		t.Fatalf("a refused upload left %d history entries", n)
	}
}

func TestStaleOutOfBandUpload_WithholdsStateFromThatSessionOnly(t *testing.T) {
	f := staleFixture(t)
	f.outOfBand(staleTestSession, "1", "37")

	if rec := f.state(staleTestSession); rec.Code != http.StatusConflict || strings.Contains(rec.Body.String(), "version\"") {
		t.Fatalf("behind session got the state: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.state("page-load_other-tab-02"); rec.Code != http.StatusOK {
		t.Fatalf("another session: %d %s", rec.Code, rec.Body.String())
	}
}

// Behind the log but not behind the snapshot: the copy is usable, but an old
// app must still not jump over changes 41 and 42.
func TestOutOfBandUpload_BehindTheLogIsTakenButWithholdsState(t *testing.T) {
	f := staleFixture(t)
	if rec := f.outOfBand(staleTestSession, "1", "40"); rec.Code != http.StatusOK {
		t.Fatalf("status = %d body %s", rec.Code, rec.Body.String())
	}
	if rec := f.state(staleTestSession); rec.Code != http.StatusConflict {
		t.Fatalf("state status = %d, want 409", rec.Code)
	}
}

// A newer app is refused the same way, but keeps getting the state: without it
// a reconnect downloads the snapshot over an import that is still waiting.
func TestStaleOutOfBandUpload_NewAppKeepsState(t *testing.T) {
	f := staleFixture(t)
	rec := f.do(http.MethodPost, "/api/v1/database/blob?space_id="+f.spaceID, f.ownerID, []byte("old copy"), map[string]string{
		"X-Database-Version": "1", "X-Mutation-Version": "37", "X-Out-Of-Band": "1",
		"X-Keeps-Log-Position": "1", appmw.HeaderClientSession: staleTestSession,
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d body %s", rec.Code, rec.Body.String())
	}
	f.requireStored(t, "full")
	if rec := f.state(staleTestSession); rec.Code != http.StatusOK {
		t.Fatalf("state status = %d, want 200", rec.Code)
	}
}

func TestOutOfBandUpload_UpToDateIsNormal(t *testing.T) {
	f := staleFixture(t)
	if rec := f.outOfBand(staleTestSession, "1", "42"); rec.Code != http.StatusOK {
		t.Fatalf("status = %d body %s", rec.Code, rec.Body.String())
	}
	if rec := f.state(staleTestSession); rec.Code != http.StatusOK {
		t.Fatalf("state status = %d, want 200", rec.Code)
	}
}

// An app without a session id is recognized by its user.
func TestStaleOutOfBandUpload_NoSessionFallsBackToUser(t *testing.T) {
	f := staleFixture(t)
	f.outOfBand("", "1", "37")
	if rec := f.state(""); rec.Code != http.StatusConflict {
		t.Fatalf("state status = %d, want 409", rec.Code)
	}
	if rec := f.state(staleTestSession); rec.Code != http.StatusOK {
		t.Fatalf("state for a session = %d, want 200", rec.Code)
	}
}
