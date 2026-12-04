package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
)

func TestFloorStatusAndReprobe(t *testing.T) {
	svc, _ := newTestService(t, &fakeRunner{name: SourceAnonymous})
	if svc.floorFor(SourceAnonymous) != anonymousFloor || svc.floorFor(SourceGH) != anonymousFloor {
		t.Fatal("expected anonymous floor when gh unusable")
	}
	if authenticatedFloor >= anonymousFloor {
		t.Fatal("authenticatedFloor must be shorter than anonymousFloor")
	}
	svc.mu.Lock()
	svc.ghRetryAfter = time.Time{}
	svc.ghClient = &GHClient{Bin: GHBinary{Path: "/nonexistent/gh"}}
	svc.mu.Unlock()
	if svc.floorFor(SourceGH) != authenticatedFloor || svc.floorFor(SourceAnonymous) != anonymousFloor {
		t.Fatal("floor mismatch with gh configured")
	}

	dir := t.TempDir()
	bin := filepath.Join(dir, "gh")
	t.Setenv(ghPathEnv, bin)
	svc2, _ := newTestService(t, &fakeRunner{name: SourceAnonymous})
	svc2.ghRetryAfter = time.Time{}
	clock := newTestClock()
	svc2.SetClock(clock.Now)
	if st := svc2.Status(); st.Available || st.Detail == "" {
		t.Fatalf("missing gh status=%+v", st)
	}
	_ = os.WriteFile(bin, []byte("#!/bin/sh\n"), 0o755)
	if svc2.Status().Available {
		t.Fatal("reprobed before interval")
	}
	clock.Advance(ghReprobeInterval)
	if st := svc2.Status(); !st.Available {
		t.Fatalf("still unavailable after reprobe interval: %+v", st)
	}
}

func TestSnapshotAndObserveErrorPreservation(t *testing.T) {
	ctx := context.Background()

	t.Run("snapshot never queries without force and records forced answers", func(t *testing.T) {
		r := &fakeRunner{name: SourceAnonymous, responses: map[string][]byte{"/repos/owner/repo/pulls": []byte(`[]`)}}
		started := make(chan string, 4)
		r.onCall = func(p string) { started <- p }
		svc, st := newTestService(t, r)
		const id = "01PRREADPATH00000000000001"
		branch := seedTaskWithWorkspace(t, st, id)
		_ = st.RecordPRFailure(ctx, "github.com/owner/repo", branch, id, "404: not found", time.Now())

		for i := 0; i < 3; i++ {
			snap, err := svc.SnapshotForTask(ctx, id, false)
			if err != nil || snap.Repo != "github.com/owner/repo" || snap.Branch != branch || len(snap.Observations) != 1 || snap.Observations[0].LastError == "" {
				t.Fatalf("snap=%+v err=%v", snap, err)
			}
		}
		select {
		case p := <-started:
			t.Fatalf("read path queried %s", p)
		case <-time.After(150 * time.Millisecond):
		}

		snap, err := svc.SnapshotForTask(ctx, id, true)
		if err != nil || len(snap.Observations) != 1 || snap.Observations[0].ObservedAt == nil || snap.Observations[0].LastError != "" {
			t.Fatalf("forced snap=%+v err=%v", snap, err)
		}
	})

	t.Run("failed refresh keeps good answer and 404 records failure", func(t *testing.T) {
		now := time.Unix(1_700_000_000, 0)
		r := &fakeRunner{
			name: SourceAnonymous,
			responses: map[string][]byte{
				"/repos/owner/repo/pulls":                  []byte(`[{"number":42,"html_url":"https://github.com/owner/repo/pull/42","title":"T","state":"open","base":{"ref":"main"},"head":{"sha":"abc"}}]`),
				"/repos/owner/repo/commits/abc/check-runs": []byte(`{"check_runs":[]}`),
				"/repos/owner/repo/commits/abc/status":     []byte(`{"state":"success","statuses":[]}`),
			},
		}
		svc, _ := newTestService(t, r)
		svc.SetClock(func() time.Time { return now })
		target := testTarget()
		if obs, err := svc.Observe(ctx, target); err != nil || obs.Source != SourceAnonymous || svc.Status().Available {
			t.Fatalf("obs=%+v err=%v", obs, err)
		}
		r.errs = map[string]error{"/repos/owner/repo/pulls": errors.New("network is down")}
		after, err := svc.Observe(ctx, target)
		if err == nil || after.Number == nil || *after.Number != 42 || after.State != "open" || !strings.Contains(after.LastError, "network is down") {
			t.Fatalf("after=%+v err=%v", after, err)
		}

		svc2, st2 := newTestService(t, &fakeRunner{name: SourceAnonymous, errs: map[string]error{"/repos/owner/repo/pulls": errors.New("404: not found")}})
		obs, err := svc2.Observe(ctx, target)
		stored, _, _ := st2.GetPRObservation(ctx, target.Repo.Canonical(), target.Branch)
		if err == nil || obs.Number != nil || obs.ObservedAt != nil || obs.LastError == "" || stored.ObservedAt != nil {
			t.Fatalf("404 obs=%+v stored=%+v err=%v", obs, stored, err)
		}
	})

	t.Run("snapshot json array, anonymous notice, and row errors", func(t *testing.T) {
		svc, st := newTestService(t, &fakeRunner{name: SourceAnonymous})
		emptySnap, err := svc.SnapshotForTask(ctx, "no-such-task", false)
		raw, _ := json.Marshal(emptySnap)
		if err != nil || !strings.Contains(string(raw), `"observations":[]`) {
			t.Fatalf("empty snap=%s err=%v", raw, err)
		}

		obsTime := time.Now().UnixMilli()
		anon := store.PRObservation{Repo: "github.com/owner/repo", HeadBranch: "kin/task/1/g1", TaskID: "t1", Source: SourceAnonymous, ObservedAt: &obsTime}
		s := Snapshot{GH: GHStatus{Available: true}, Branch: "kin/task/1/g1", Observations: []store.PRObservation{anon}}
		svc.applyAnonymousNotice(&s)
		if s.Notice != anonymousNotice {
			t.Fatalf("notice=%q", s.Notice)
		}
		gh := anon
		gh.HeadBranch, gh.Source = "kin/task/1/g2", SourceGH
		s = Snapshot{GH: GHStatus{Available: true}, Branch: "kin/task/1/g2", Observations: []store.PRObservation{gh, anon}}
		svc.applyAnonymousNotice(&s)
		if s.Notice != "" {
			t.Fatalf("unexpected notice=%q", s.Notice)
		}
		s = Snapshot{GH: GHStatus{Available: true}, Observations: []store.PRObservation{}}
		svc.applyAnonymousNotice(&s)
		if s.Notice != "" {
			t.Fatalf("unexpected empty notice=%q", s.Notice)
		}

		branch := seedTaskWithWorkspace(t, st, "t1")
		_ = st.RecordPRObservation(ctx, store.PRObservation{Repo: "github.com/owner/repo", HeadBranch: branch, TaskID: "t1", Number: number(7), State: "open", Source: SourceGH, ObservedAt: &obsTime})
		_ = st.RecordPRFailure(ctx, "github.com/owner/repo", branch, "t1", "gh: not found", time.Now())
		snap, err := svc.SnapshotForTask(ctx, "t1", false)
		if err != nil || snap.Notice != "" || len(snap.Observations) != 1 || snap.Observations[0].LastError != "gh: not found" || *snap.Observations[0].Number != 7 {
			t.Fatalf("cached error snap=%+v err=%v", snap, err)
		}

		svc2, st2 := newTestService(t, &fakeRunner{name: SourceAnonymous})
		seedTaskWithWorkspace(t, st2, "t2")
		snap2, err := svc2.SnapshotForTask(ctx, "t2", true)
		if err != nil || snap2.Notice != "" || len(snap2.Observations) != 1 || snap2.Observations[0].LastError == "" {
			t.Fatalf("forced error snap=%+v err=%v", snap2, err)
		}
	})
}

func TestReconcileBudgetsAndRateLimit(t *testing.T) {
	ctx := context.Background()

	t.Run("skips fresh, merged, and recently attempted rows", func(t *testing.T) {
		r := &fakeRunner{name: SourceAnonymous, responses: map[string][]byte{"/repos/owner/repo/pulls": []byte(`[]`)}}
		svc, st := newTestService(t, r)
		clock := newTestClock()
		svc.SetClock(clock.Now)
		seedWatchedTask(t, st, "t")
		now := clock.Now().UnixMilli()
		stale := clock.Now().Add(-2 * anonymousFloor).UnixMilli()
		_ = st.RecordPRObservation(ctx, store.PRObservation{Repo: "github.com/owner/repo", HeadBranch: "b-open", TaskID: "t", Number: number(1), State: "open", Source: SourceAnonymous, ObservedAt: &now})
		_ = st.RecordPRObservation(ctx, store.PRObservation{Repo: "github.com/owner/repo", HeadBranch: "b-merged", TaskID: "t", Number: number(2), State: "merged", Source: SourceAnonymous})
		if n, err := svc.Reconcile(ctx, 10); err != nil || n != 0 || len(r.calls) != 0 {
			t.Fatalf("fresh/merged n=%d calls=%v err=%v", n, r.calls, err)
		}

		_ = st.RecordPRObservation(ctx, store.PRObservation{Repo: "github.com/owner/repo", HeadBranch: "b-failing", TaskID: "t", Number: number(7), State: "open", Source: SourceAnonymous, ObservedAt: &stale, AttemptedAt: now})
		if _, err := svc.Reconcile(ctx, 10); err != nil || len(r.calls) != 0 {
			t.Fatalf("recent attempt queried: %v %v", r.calls, err)
		}
		clock.Advance(anonymousFloor)
		if _, err := svc.Reconcile(ctx, 10); err != nil || len(r.calls) == 0 {
			t.Fatalf("aged attempt not retried: err=%v", err)
		}
	})

	t.Run("hourly anonymous budget, gh fallback charging, forced bypass, and skipped rows", func(t *testing.T) {
		r := &fakeRunner{name: SourceAnonymous, responses: map[string][]byte{"/repos/owner/repo/pulls": []byte(`[]`)}}
		svc, st := newTestService(t, r)
		clock := newTestClock()
		svc.SetClock(clock.Now)
		svc.ghClient = &GHClient{Bin: GHBinary{Path: "/nonexistent/gh"}}
		seedWatchedTask(t, st, "t")

		stale := clock.Now().Add(-2 * authenticatedFloor).UnixMilli()
		for i := 0; i < anonymousBudgetPerHour+5; i++ {
			_ = st.RecordPRObservation(ctx, store.PRObservation{
				Repo: "github.com/owner/repo", HeadBranch: fmt.Sprintf("b-%02d", i), TaskID: "t",
				Number: number(i + 1), State: "open", Source: SourceGH, ObservedAt: &stale, AttemptedAt: stale,
			})
		}
		n, err := svc.Reconcile(ctx, 25)
		if err != nil || n > anonymousBudgetPerHour || len(r.calls) > anonymousBudgetPerHour {
			t.Fatalf("budget exceeded: n=%d calls=%d err=%v", n, len(r.calls), err)
		}
		spent := len(r.calls)
		if _, err := svc.Observe(ctx, Target{TaskID: "t", Repo: Repo{Owner: "owner", Name: "repo"}, Branch: "b-00"}); err != nil || len(r.calls) != spent+1 {
			t.Fatalf("forced query blocked or miscounted: calls=%d spent=%d err=%v", len(r.calls), spent, err)
		}
		clock.Advance(time.Hour)
		before := len(r.calls)
		if _, err := svc.Reconcile(ctx, 25); err != nil || len(r.calls) == before {
			t.Fatalf("budget did not reset after 1h: calls=%d err=%v", len(r.calls), err)
		}

		// Fresh rows don't burn budget before reaching a stale row.
		r2 := &fakeRunner{name: SourceAnonymous, responses: map[string][]byte{"/repos/owner/repo/pulls": []byte(`[]`)}}
		svc2, st2 := newTestService(t, r2)
		c2 := newTestClock()
		svc2.SetClock(c2.Now)
		seedWatchedTask(t, st2, "t")
		now := c2.Now().UnixMilli()
		for i := 0; i < anonymousBudgetPerHour+2; i++ {
			_ = st2.RecordPRObservation(ctx, store.PRObservation{Repo: "github.com/owner/repo", HeadBranch: fmt.Sprintf("fresh-%02d", i), TaskID: "t", Number: number(i + 1), State: "open", Source: SourceAnonymous, ObservedAt: &now})
		}
		_, _ = svc2.Reconcile(ctx, 25)
		stale2 := c2.Now().Add(-2 * anonymousFloor).UnixMilli()
		_ = st2.RecordPRObservation(ctx, store.PRObservation{Repo: "github.com/owner/repo", HeadBranch: "stale-00", TaskID: "t", Number: number(99), State: "open", Source: SourceAnonymous, ObservedAt: &stale2, AttemptedAt: stale2})
		if n2, err := svc2.Reconcile(ctx, 25); err != nil || n2 != 1 {
			t.Fatalf("n2=%d err=%v", n2, err)
		}
	})

	t.Run("rate limit backoff and expiry", func(t *testing.T) {
		r := &fakeRunner{name: SourceAnonymous, errs: map[string]error{"/repos/owner/repo/pulls": fmt.Errorf("%w: rate", ErrRateLimited)}}
		svc, _ := newTestService(t, r)
		now := time.Unix(1_700_000_000, 0)
		svc.SetClock(func() time.Time { return now })
		if _, err := svc.Observe(ctx, testTarget()); err == nil || len(r.calls) == 0 {
			t.Fatal("expected initial error and call")
		}
		after := len(r.calls)
		for i := 0; i < 5; i++ {
			now = now.Add(time.Minute)
			if _, err := svc.Observe(ctx, testTarget()); err == nil {
				t.Fatal("expected backoff error")
			}
		}
		if len(r.calls) != after {
			t.Fatalf("calls during backoff=%d", len(r.calls)-after)
		}
		now = now.Add(anonymousRateLimitBackoff)
		_, _ = svc.Observe(ctx, testTarget())
		if len(r.calls) <= after {
			t.Fatal("backoff never expired")
		}
	})
}

type heldRunner struct {
	mu      sync.Mutex
	pulls   []string
	reads   int
	entered chan struct{}
	release chan struct{}
}

func (r *heldRunner) Name() string { return SourceAnonymous }

func (r *heldRunner) apiGet(ctx context.Context, path string, _ [][2]string) ([]byte, error) {
	if !strings.HasSuffix(path, "/pulls") {
		return []byte(`{}`), nil
	}
	r.mu.Lock()
	idx := r.reads
	r.reads++
	r.mu.Unlock()
	if idx == 0 && r.entered != nil {
		close(r.entered)
		select {
		case <-r.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if idx < len(r.pulls) {
		return []byte(r.pulls[idx]), nil
	}
	return []byte(`[]`), nil
}

func TestTargetForTaskAndCoalescing(t *testing.T) {
	ctx := context.Background()

	svc, st := newTestService(t, &fakeRunner{name: SourceAnonymous})
	if target, ok, err := svc.TargetForTask(ctx, "no-such-task"); err != nil || ok {
		t.Fatalf("missing=%+v ok=%v err=%v", target, ok, err)
	}
	_ = st.InsertTask(ctx, store.Task{
		ID: "remote", Title: "t", Agent: "claude-code", Cwd: "/work/app", Prompt: "p", Status: "running",
		CreatedAt: store.NowMilli(), ExecutingDeviceID: "node-1", WorkspaceRepo: "github.com/Owner/App", WorkspaceBranch: "kin/task/1/g1",
	})
	if target, ok, err := svc.TargetForTask(ctx, "remote"); err != nil || !ok || target.Repo.Canonical() != "github.com/owner/app" || target.Branch != "kin/task/1/g1" {
		t.Fatalf("remote=%+v ok=%v err=%v", target, ok, err)
	}
	for i, tc := range []struct{ repo, branch string }{
		{"github.com/owner/app", ""}, {"", "kin/task/1/g1"}, {"gitlab.com/owner/app", "kin/task/1/g1"},
	} {
		id := fmt.Sprintf("partial-%d", i)
		_ = st.InsertTask(ctx, store.Task{
			ID: id, Title: "t", Agent: "claude-code", Cwd: "/work/app", Prompt: "p", Status: "running",
			CreatedAt: store.NowMilli(), ExecutingDeviceID: "node-1", WorkspaceRepo: tc.repo, WorkspaceBranch: tc.branch,
		})
		if target, ok, err := svc.TargetForTask(ctx, id); err != nil || ok {
			t.Fatalf("%s: target=%+v ok=%v err=%v", id, target, ok, err)
		}
	}
	_ = st.Close()
	if _, _, err := svc.TargetForTask(ctx, "no-such-task"); err == nil {
		t.Fatal("closed store returned nil error")
	}

	// Coalesce concurrent lookups.
	held := &heldRunner{pulls: []string{`[{"number":7,"state":"open","head":{"sha":"abc"},"base":{"ref":"main"}}]`}, entered: make(chan struct{}), release: make(chan struct{})}
	svc2, _ := newTestService(t, held)
	first := make(chan error, 1)
	go func() { _, err := svc2.Observe(ctx, testTarget()); first <- err }()
	<-held.entered
	time.AfterFunc(80*time.Millisecond, func() { close(held.release) })
	if _, err := svc2.Observe(ctx, testTarget()); err != nil {
		t.Fatal(err)
	}
	if err := <-first; err != nil || held.reads != 1 {
		t.Fatalf("first=%v reads=%d", err, held.reads)
	}

	// Slow older answer does not overwrite newer answer.
	held2 := &heldRunner{
		pulls:   []string{`[{"number":7,"state":"open","head":{"sha":"abc"},"base":{"ref":"main"}}]`, `[{"number":9,"state":"closed","head":{"sha":"def"},"base":{"ref":"main"}}]`},
		entered: make(chan struct{}), release: make(chan struct{}),
	}
	svc3, st3 := newTestService(t, held2)
	clock := newTestClock()
	svc3.SetClock(clock.Now)
	older := make(chan store.PRObservation, 1)
	go func() { obs, _ := svc3.observe(ctx, testTarget(), false); older <- obs }()
	<-held2.entered
	clock.Advance(2 * time.Second)
	newer, err := svc3.observe(ctx, testTarget(), true)
	if err != nil || newer.Number == nil || *newer.Number != 9 {
		t.Fatalf("newer=%+v err=%v", newer, err)
	}
	close(held2.release)
	if stale := <-older; stale.Number == nil || *stale.Number != 9 {
		t.Fatalf("stale=%+v", stale)
	}
	if row, _, _ := st3.GetPRObservation(ctx, "github.com/owner/repo", testTarget().Branch); row.Number == nil || *row.Number != 9 || row.State != "closed" || *row.ObservedAt != clock.Now().UnixMilli() {
		t.Fatalf("row=%+v", row)
	}
}
