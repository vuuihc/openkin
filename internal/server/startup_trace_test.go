package server

import (
	"bytes"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"
)

type stepClock struct {
	t    time.Time
	step time.Duration
}

func (c *stepClock) now() time.Time {
	if c.step == 0 {
		return c.t
	}
	now := c.t
	c.t = c.t.Add(c.step)
	return now
}

func TestStartupTrace(t *testing.T) {
	origin := time.Unix(1_700_000_000, 0)
	t.Run("origin env and implausible values", func(t *testing.T) {
		t.Setenv("KIN_STARTUP_TRACE", "1")
		t.Setenv("KIN_STARTUP_ORIGIN_MS", strconv.FormatInt(origin.UnixMilli(), 10))
		var out bytes.Buffer
		tr := startupTraceFromEnv(&out, (&stepClock{t: origin.Add(120 * time.Millisecond)}).now)
		tr.mark("process")
		tr.mark("state-dir")
		if got, want := out.String(), "kin: startup process 120ms total=120ms\nkin: startup state-dir 0ms total=120ms\n"; got != want {
			t.Fatalf("got=%q want %q", got, want)
		}

		for _, bad := range []string{
			strconv.FormatInt(origin.Add(5*time.Second).UnixMilli(), 10),
			strconv.FormatInt(origin.Add(-11*time.Minute).UnixMilli(), 10),
			"not-a-timestamp",
		} {
			t.Setenv("KIN_STARTUP_ORIGIN_MS", bad)
			out.Reset()
			startupTraceFromEnv(&out, (&stepClock{t: origin}).now).mark("process")
			if out.String() != "kin: startup process 0ms total=0ms\n" {
				t.Fatalf("bad=%q got=%q", bad, out.String())
			}
		}
	})

	t.Run("unset origin, silent default, phases, idempotency", func(t *testing.T) {
		t.Setenv("KIN_STARTUP_TRACE", "1")
		t.Setenv("KIN_STARTUP_ORIGIN_MS", "")
		var out bytes.Buffer
		tr := startupTraceFromEnv(&out, (&stepClock{t: time.Unix(0, 0), step: 10 * time.Millisecond}).now)
		tr.mark("process")
		tr.mark("state-dir")
		if out.String() != "kin: startup process 10ms total=10ms\nkin: startup state-dir 10ms total=20ms\n" {
			t.Fatalf("unset origin=%q", out.String())
		}

		t.Setenv("KIN_STARTUP_TRACE", "")
		out.Reset()
		tr = startupTraceFromEnv(&out, (&stepClock{t: time.Unix(0, 0), step: 10 * time.Millisecond}).now)
		tr.mark("ready")
		if out.Len() != 0 {
			t.Fatalf("expected silence, got %q", out.String())
		}

		out.Reset()
		tr = newStartupTrace(true, &out, (&stepClock{t: time.Unix(0, 0), step: 10 * time.Millisecond}).now)
		phases := []string{"state-dir", "lock", "store-open", "device", "adopt", "agents", "engine-build", "engine-start", "browser", "listen", "ready"}
		for _, p := range phases {
			tr.mark(p)
		}
		lines := strings.Split(strings.TrimSuffix(out.String(), "\n"), "\n")
		if len(lines) != len(phases) {
			t.Fatalf("lines=%d", len(lines))
		}
		for i, p := range phases {
			if want := fmt.Sprintf("kin: startup %s 10ms total=%dms", p, 10*(i+1)); lines[i] != want {
				t.Errorf("line %d=%q want %q", i, lines[i], want)
			}
		}

		out.Reset()
		tr = newStartupTrace(true, &out, (&stepClock{t: time.Unix(0, 0), step: 10 * time.Millisecond}).now)
		tr.mark("store-open")
		tr.mark("store-open")
		tr.mark("device")
		if out.String() != "kin: startup store-open 10ms total=10ms\nkin: startup device 10ms total=20ms\n" {
			t.Fatalf("idempotency=%q", out.String())
		}
	})
}
