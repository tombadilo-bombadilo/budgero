package handler

import (
	"testing"
	"time"
)

func TestProviderSyncState_TracksLastSuccess(t *testing.T) {
	var s providerSyncState
	t0 := time.Date(2026, 12, 4, 1, 0, 0, 0, time.UTC)
	s.start(t0)

	s.finish(t0.Add(time.Hour), false)
	_, _, lastSuccess, lastOK := s.snapshot()
	if !lastSuccess.IsZero() || lastOK {
		t.Fatalf("after a failed cycle: lastSuccess=%v lastOK=%v", lastSuccess, lastOK)
	}

	s.finish(t0.Add(2*time.Hour), true)
	s.finish(t0.Add(3*time.Hour), false)
	started, lastFinish, lastSuccess, lastOK := s.snapshot()
	if !started.Equal(t0) || !lastFinish.Equal(t0.Add(3*time.Hour)) || !lastSuccess.Equal(t0.Add(2*time.Hour)) || lastOK {
		t.Fatalf("snapshot = %v %v %v %v", started, lastFinish, lastSuccess, lastOK)
	}
}
