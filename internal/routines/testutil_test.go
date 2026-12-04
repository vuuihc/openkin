package routines

import (
	"context"
	"encoding/json"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

type stubAdapter struct {
	mu      sync.Mutex
	specs   []adapter.TaskSpec
	hang    chan struct{}
	started chan struct{}
}

func (a *stubAdapter) Start(_ context.Context, spec adapter.TaskSpec) (adapter.RunHandle, error) {
	a.mu.Lock()
	a.specs = append(a.specs, spec)
	hang := a.hang
	started := a.started
	a.mu.Unlock()
	if started != nil {
		select {
		case started <- struct{}{}:
		default:
		}
	}
	ch := make(chan adapter.Event, 1)
	if hang == nil {
		ch <- adapter.Event{Type: "result", Payload: json.RawMessage(`{"text":"TLDR: quiet\nnoteworthy: false"}`)}
		close(ch)
		return stubHandle{ch: ch}, nil
	}
	go func() {
		<-hang
		close(ch)
	}()
	return stubHandle{ch: ch, hang: hang}, nil
}

func (a *stubAdapter) Specs() []adapter.TaskSpec {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]adapter.TaskSpec(nil), a.specs...)
}

func (h *schedHarness) WaitSpecs(n int) []adapter.TaskSpec {
	h.t.Helper()
	deadline := time.NewTimer(3 * time.Second)
	defer deadline.Stop()
	for len(h.ad.Specs()) < n {
		select {
		case <-h.ad.started:
		case <-deadline.C:
			tasks, _ := h.st.ListTasks(context.Background(), store.ListTasksOpts{Scope: store.Unscoped()})
			var evs []store.Event
			if len(tasks) > 0 {
				evs, _ = h.st.ListEvents(context.Background(), tasks[len(tasks)-1].ID, 0)
			}
			h.t.Fatalf("timed out waiting for %d specs (got %d); tasks=%+v evs=%+v", n, len(h.ad.Specs()), tasks, evs)
		}
	}
	return h.ad.Specs()
}

type stubHandle struct {
	ch   chan adapter.Event
	hang chan struct{}
}

func (h stubHandle) Events() <-chan adapter.Event { return h.ch }
func (h stubHandle) Cancel() error                { return nil }

type schedHarness struct {
	t     *testing.T
	st    *store.Store
	ad    *stubAdapter
	eng   *task.Engine
	sched *Scheduler
	now   time.Time
	cwd   string
}

func newSchedHarness(t *testing.T, opts ...func(*Scheduler)) *schedHarness {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	ad := &stubAdapter{started: make(chan struct{}, 16)}
	bus := task.NewBus()
	eng := task.NewEngineFromAdapters(st, map[string]adapter.Adapter{"stub": ad}, bus, 4)
	if err := eng.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		eng.Close()
		_ = st.Close()
	})
	h := &schedHarness{
		t:   t,
		st:  st,
		ad:  ad,
		eng: eng,
		now: time.Date(2026, 4, 2, 9, 0, 0, 0, time.UTC),
		cwd: t.TempDir(),
	}
	s := &Scheduler{
		Store:       st,
		Engine:      eng,
		DeviceID:    "dev-local",
		Clock:       func() time.Time { return h.now },
		Concurrency: 2,
	}
	for _, fn := range opts {
		fn(s)
	}
	h.sched = s
	return h
}

func (h *schedHarness) insertRoutine(id string, mut ...func(*store.Routine)) store.Routine {
	h.t.Helper()
	r := store.Routine{
		ID:              id,
		Title:           "Check PRs",
		Cwd:             h.cwd,
		Agent:           "stub",
		PermissionMode:  adapter.PermissionAcceptEdits,
		Prompt:          "check things",
		IntervalSecs:    3600,
		Enabled:         true,
		NextDueAt:       h.now.Add(-time.Minute).UnixMilli(),
		CreatedAt:       h.now.Add(-time.Hour).UnixMilli(),
		MissedRunPolicy: "coalesce",
		Lane:            "routine",
	}
	for _, fn := range mut {
		fn(&r)
	}
	if err := h.st.InsertRoutine(context.Background(), r); err != nil {
		h.t.Fatal(err)
	}
	return r
}
