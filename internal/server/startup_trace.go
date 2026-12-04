package server

import (
	"fmt"
	"io"
	"os"
	"strconv"
	"time"
)

type startupTrace struct {
	enabled bool
	w       io.Writer
	now     func() time.Time
	start   time.Time
	last    time.Time
	seen    map[string]bool
}

// startupOriginEnv names the epoch-ms instant at which the launcher started
// this process. It is read once, at trace construction.
const startupOriginEnv = "KIN_STARTUP_ORIGIN_MS"

const startupOriginMaxAge = 10 * time.Minute

func startupTraceFromEnv(w io.Writer, now func() time.Time) *startupTrace {
	enabled := os.Getenv("KIN_STARTUP_TRACE") == "1"
	origin, ok := time.Time{}, false
	if enabled {
		origin, ok = startupOriginFromEnv(now)
	}
	t := newStartupTrace(enabled, w, now)
	if ok {
		t.start = origin
		t.last = origin
	}
	return t
}

func startupOriginFromEnv(now func() time.Time) (time.Time, bool) {
	raw := os.Getenv(startupOriginEnv)
	if raw == "" {
		return time.Time{}, false
	}
	ms, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return time.Time{}, false
	}
	origin := time.UnixMilli(ms)
	age := now().Sub(origin)
	if age < 0 || age > startupOriginMaxAge {
		return time.Time{}, false
	}
	return origin, true
}

func newStartupTrace(enabled bool, w io.Writer, now func() time.Time) *startupTrace {
	t := &startupTrace{enabled: enabled}
	if !enabled {
		return t
	}
	t.w = w
	t.now = now
	t.start = now()
	t.last = t.start
	t.seen = make(map[string]bool)
	return t
}

func (t *startupTrace) mark(phase string) {
	if t == nil || !t.enabled || t.seen[phase] {
		return
	}
	t.seen[phase] = true
	at := t.now()
	delta := at.Sub(t.last)
	t.last = at
	fmt.Fprintf(t.w, "kin: startup %s %dms total=%dms\n", phase, delta.Milliseconds(), at.Sub(t.start).Milliseconds())
}
