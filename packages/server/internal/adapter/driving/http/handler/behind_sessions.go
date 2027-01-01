package handler

import (
	"sync"
	"time"

	"budgero-server/internal/adapter/driving/http/middleware"

	"github.com/labstack/echo/v4"
)

// behindSessionTTL is how long a session that uploaded an out-of-band
// snapshot from behind the mutation log gets no sync state.
const behindSessionTTL = time.Minute

// headerKeepsLogPosition is sent with out-of-band uploads by apps that do not
// jump to the end of the log afterwards (1.30.3 and later).
const headerKeepsLogPosition = "X-Keeps-Log-Position"

// behindSessions remembers page loads that just uploaded (or tried to upload)
// an out-of-band snapshot while they had not applied the whole mutation log.
//
// Apps up to 1.30.1 ask for the sync state right after such an upload, also
// when it was refused, and move their log position to the end of the log. The
// changes in between are then never applied there, and the next upload
// publishes the incomplete budget as if it were complete (lost changes,
// 2026-12-21). Without an answer they keep their position and catch up.
// Newer apps say that they keep their position and are never held back.
type behindSessions struct {
	mu    sync.Mutex
	until map[string]time.Time
	now   func() time.Time
}

func (b *behindSessions) clock() time.Time {
	if b.now != nil {
		return b.now()
	}
	return time.Now()
}

func behindKey(c echo.Context, spaceID string) string {
	session := middleware.ClientSession(c)
	if session == "" {
		// Apps without a session id: the user is the closest thing known.
		session = "user:" + middleware.GetUserIDFromContext(c)
	}
	return spaceID + "|" + session
}

func (b *behindSessions) mark(key string) {
	now := b.clock()
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.until == nil {
		b.until = make(map[string]time.Time)
	}
	for k, t := range b.until {
		if !now.Before(t) {
			delete(b.until, k)
		}
	}
	b.until[key] = now.Add(behindSessionTTL)
}

func (b *behindSessions) marked(key string) bool {
	now := b.clock()
	b.mu.Lock()
	defer b.mu.Unlock()
	return now.Before(b.until[key])
}
