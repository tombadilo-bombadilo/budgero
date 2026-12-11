package middleware

import (
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// IPLimiter is a small per-IP token bucket: perMinute events per minute with
// a burst of perMinute. Idle entries are dropped after ten minutes.
type IPLimiter struct {
	mu        sync.Mutex
	limit     rate.Limit
	burst     int
	entries   map[string]*ipLimiterEntry
	lastSweep time.Time
	now       func() time.Time
}

type ipLimiterEntry struct {
	limiter  *rate.Limiter
	lastSeen time.Time
}

const ipLimiterIdle = 10 * time.Minute

// NewIPLimiter allows perMinute events per IP per minute.
func NewIPLimiter(perMinute int) *IPLimiter {
	return &IPLimiter{
		limit:   rate.Limit(float64(perMinute) / 60.0),
		burst:   perMinute,
		entries: make(map[string]*ipLimiterEntry),
		now:     time.Now,
	}
}

func (l *IPLimiter) entry(ip string) *ipLimiterEntry {
	now := l.now()
	if now.Sub(l.lastSweep) > ipLimiterIdle {
		for k, e := range l.entries {
			if now.Sub(e.lastSeen) > ipLimiterIdle {
				delete(l.entries, k)
			}
		}
		l.lastSweep = now
	}
	e, ok := l.entries[ip]
	if !ok {
		e = &ipLimiterEntry{limiter: rate.NewLimiter(l.limit, l.burst)}
		l.entries[ip] = e
	}
	e.lastSeen = now
	return e
}

// Allow takes one event for ip; false when the IP is over its limit.
func (l *IPLimiter) Allow(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.entry(ip).limiter.AllowN(l.now(), 1)
}

// Exhausted reports whether ip has no event left, without taking one.
func (l *IPLimiter) Exhausted(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.entry(ip).limiter.TokensAt(l.now()) < 1
}
