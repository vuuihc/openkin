package task

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
)

func TestACancelAndTheRunItRefusedCannotBothEndTheTask(t *testing.T) {
	const placedExecution = "exec-placed-by-the-test"
	cases := []struct {
		name    string
		max     int
		branch  string
		arrange func(t *testing.T, ctx context.Context, e *Engine, st *store.Store) (string, string)
	}{
		{
			name:   "no handle yet",
			max:    4,
			branch: "no handle",
			arrange: func(t *testing.T, ctx context.Context, e *Engine, _ *store.Store) (string, string) {
				t.Helper()
				tk := mustCreate(t, e, CreateRequest{Prompt: "start"})
				var execID string
				waitCond(t, 3*time.Second, "task did not reach claimed-but-unstarted state", func() bool {
					e.mu.Lock()
					defer e.mu.Unlock()
					execID = e.activeRuns[tk.ID]
					_, hasHandle := e.handles[tk.ID]
					return execID != "" && !hasHandle
				})
				return tk.ID, execID
			},
		},
		{
			name:   "still in start queue",
			max:    1,
			branch: "in queue",
			arrange: func(t *testing.T, ctx context.Context, e *Engine, st *store.Store) (string, string) {
				t.Helper()
				id, err := e.newID()
				if err != nil {
					t.Fatal(err)
				}
				insertTask(t, st, store.Task{ID: id, Title: "queued", Status: StatusQueued})
				e.mu.Lock()
				e.queue = append(e.queue, id)
				e.activeRuns[id] = placedExecution
				e.mu.Unlock()
				return id, placedExecution
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			notifier := newParkedNotifier()
			gate := make(chan struct{})
			t.Cleanup(func() { close(gate) })
			e, st := testEngine(t, tc.max, &fakeAdapter{events: liveRunEvents(), runFor: 30 * time.Second, gate: gate})
			e.SetNotifier(notifier)
			t.Cleanup(notifier.releaseAll)

			taskID, execID := tc.arrange(t, ctx, e, st)
			canceled := make(chan error, 1)
			go func() {
				_, err := e.Cancel(ctx, taskID)
				canceled <- err
			}()

			select {
			case <-notifier.reached:
			case <-time.After(5 * time.Second):
				t.Fatal("cancel did not reach terminal notification")
			}
			_, deliverErr := e.finishRun(ctx, taskID, execID, StatusSucceeded, nil, nil)
			notifier.releaseAll()
			if err := <-canceled; err != nil {
				t.Fatalf("cancel: %v", err)
			}
			if !errors.Is(deliverErr, store.ErrConflict) {
				t.Fatalf("deliverErr=%v want ErrConflict", deliverErr)
			}
			if got := notifier.announced(); len(got) != 1 || got[0] != StatusCanceled {
				t.Fatalf("announced=%v want [canceled]", got)
			}
			final, err := e.Get(ctx, taskID)
			if err != nil || final.Status != StatusCanceled || final.FinishedAt == nil || *final.FinishedAt == 0 {
				t.Fatalf("final=%+v err=%v", final, err)
			}
		})
	}
}

func TestACancelThatCannotWriteLeavesTheRunEntryAndTheLabelAlone(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 1, &fakeAdapter{events: liveRunEvents(), runFor: 30 * time.Second})
	id, err := e.newID()
	if err != nil {
		t.Fatal(err)
	}
	insertTask(t, st, store.Task{ID: id, Title: "queued", Status: StatusQueued})
	const placedExecution, message = "exec-placed-by-the-test", "the message no run has been handed"
	e.mu.Lock()
	e.queue = append(e.queue, id)
	e.activeRuns[id] = placedExecution
	e.queuedMessage[id] = message
	e.mu.Unlock()

	dead, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := e.cancelUnstarted(dead, id); err == nil {
		t.Fatal("cancel succeeded despite canceled ctx")
	}
	e.mu.Lock()
	execID, label := e.activeRuns[id], e.queuedMessage[id]
	e.mu.Unlock()
	if execID != placedExecution || label != message {
		t.Fatalf("execID=%q label=%q", execID, label)
	}
	if tk, _ := st.GetTask(ctx, id); tk.Status != StatusQueued {
		t.Fatalf("status=%s want queued", tk.Status)
	}
}

func TestACancelReportsUndeliveredFollowUpOnlyWhenUnstarted(t *testing.T) {
	ctx := context.Background()
	for _, started := range []bool{false, true} {
		name := "queued follow-up reports unanswered"
		maxConc := 1
		if started {
			name = "running turn took follow-up so says nothing"
			maxConc = 4
		}
		t.Run(name, func(t *testing.T) {
			e, st := testEngine(t, maxConc, longRunningAdapter())
			tk := mustCreate(t, e, CreateRequest{Prompt: "start"})
			waitHandle(t, e, tk.ID, 2*time.Second)
			const msg = "also check the logs"
			if _, err := e.FollowUp(ctx, tk.ID, msg); err != nil {
				t.Fatal(err)
			}
			if _, ok, err := e.deliverQueuedPrompt(ctx, tk.ID); err != nil || !ok {
				t.Fatalf("deliver=(%v, %v)", ok, err)
			}
			if started {
				waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
				waitHandle(t, e, tk.ID, 2*time.Second)
				_, _ = e.Cancel(ctx, tk.ID)
				if n := reportsNaming(t, st, tk.ID, 0, msg); n != 0 {
					t.Fatalf("reports=%d want 0", n)
				}
				return
			}
			if _, err := e.Cancel(ctx, tk.ID); err != nil {
				t.Fatal(err)
			}
			if userEventsNaming(t, st, tk.ID, msg) != 1 || reportsNaming(t, st, tk.ID, 0, msg) != 1 {
				t.Fatal("expected 1 user event and 1 undelivered error report")
			}
			if final, _ := e.Get(ctx, tk.ID); final.Status != StatusCanceled {
				t.Fatalf("status=%s", final.Status)
			}
		})
	}
}

func TestADeliveryThatLosesTheGapToACancelReportsItsMessage(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 1, &fakeAdapter{events: liveRunEvents(), runFor: 30 * time.Second})
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	e.setEventWriter(&hookEventWriter{
		inner: e.eventWriter(),
		onAppend: func(_, typ string, payload json.RawMessage) error {
			if typ == "message" && bytes.Contains(payload, []byte(`"source":"follow_up"`)) {
				once.Do(func() {
					close(entered)
					<-release
				})
			}
			return nil
		},
	})
	id, err := e.newID()
	if err != nil {
		t.Fatal(err)
	}
	insertTask(t, st, store.Task{ID: id, Title: "boundary", Status: StatusSucceeded})
	const message = "also check the logs"
	if _, err := st.AppendPendingPrompt(ctx, store.PendingPrompt{TaskID: id, Prompt: message}); err != nil {
		t.Fatal(err)
	}

	type delivery struct {
		ok  bool
		err error
	}
	done := make(chan delivery, 1)
	go func() {
		_, ok, err := e.deliverQueuedPrompt(ctx, id)
		done <- delivery{ok: ok, err: err}
	}()
	<-entered
	if tk, _ := st.GetTask(ctx, id); tk.Status != StatusQueued {
		t.Fatalf("status=%s want queued", tk.Status)
	}
	if _, err := e.Cancel(ctx, id); err != nil {
		t.Fatal(err)
	}
	close(release)

	got := <-done
	if !got.ok || got.err == nil || !strings.Contains(got.err.Error(), "could not be delivered") || !strings.Contains(got.err.Error(), message) {
		t.Fatalf("delivery=%+v", got)
	}
	e.reportUndelivered(ctx, id, got.err)
	if userEventsNaming(t, st, id, message) != 1 || reportsNaming(t, st, id, 0, message) != 1 {
		t.Fatal("expected 1 user event and 1 report")
	}
	if final, _ := e.Get(ctx, id); final.Status != StatusCanceled {
		t.Fatalf("status=%s", final.Status)
	}
	e.mu.Lock()
	_, labeled := e.queuedMessage[id]
	var queued bool
	for _, qid := range e.queue {
		queued = queued || qid == id
	}
	e.mu.Unlock()
	if queued || labeled {
		t.Fatalf("queued=%v labeled=%v", queued, labeled)
	}
}
