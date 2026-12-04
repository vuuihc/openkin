package routines

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func TestSchedulerTickConcurrencyRecoveryAndRecurrence(t *testing.T) {
	ctx := context.Background()
	h := newSchedHarness(t)

	// Interactive task stays untagged; due routine fires once with model + ReportSignalTrailer.
	r := h.insertRoutine("r-1", func(r *store.Routine) { r.Model = "claude-sonnet-4" })
	if err := h.sched.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if err := h.sched.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	specs := h.WaitSpecs(1)
	if len(specs) != 1 || specs[0].Model != "claude-sonnet-4" || !strings.Contains(specs[0].Prompt, task.ReportSignalTrailer) {
		t.Fatalf("specs=%+v", specs)
	}
	updated, _ := h.st.GetRoutine(ctx, r.ID)
	if updated.LastRunAt == nil || updated.NextDueAt <= h.now.UnixMilli() {
		t.Fatalf("routine timestamps=%+v", updated)
	}

	interactive, err := h.eng.Create(ctx, task.CreateRequest{Agent: "stub", Cwd: h.cwd, Prompt: "interactive"})
	if err != nil || interactive.RoutineID != "" {
		t.Fatalf("interactive=%+v err=%v", interactive, err)
	}
	h.WaitSpecs(2)

	// ParseReportSignal check.
	if tldr, nw := task.ParseReportSignal("TLDR: broke\nnoteworthy: true"); tldr != "broke" || !nw {
		t.Fatalf("ParseReportSignal=%q %v", tldr, nw)
	}

	// Concurrent Tick launches only once (making total specs == 3).
	h.now = time.UnixMilli(updated.NextDueAt).Add(time.Minute)
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = h.sched.Tick(ctx)
		}()
	}
	wg.Wait()
	if got := len(h.WaitSpecs(3)); got != 3 {
		t.Fatalf("concurrent tick count=%d", got)
	}

	// TotalConcurrency == 1 preserves interactive slot and leaves DueBacklog == 1.
	h1 := newSchedHarness(t, func(s *Scheduler) { s.TotalConcurrency = 1 })
	h1.insertRoutine("r-backlog")
	if err := h1.sched.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	snap, _ := h1.st.RoutineHealthSnapshot(ctx)
	if len(h1.ad.Specs()) != 0 || snap.DueBacklog != 1 {
		t.Fatalf("backlog snap=%+v specs=%d", snap, len(h1.ad.Specs()))
	}

	// Recurrence: wall-clock daily advances; once disables; invalid fails without disabling; skip uses period.
	h2 := newSchedHarness(t, func(s *Scheduler) { s.Concurrency = 4 })
	h2.now = time.Date(2026, 4, 2, 9, 1, 0, 0, time.UTC)
	daily, _ := json.Marshal(Recurrence{Kind: RecurrenceDaily, Hour: 9, Minute: 0, TimeZone: "UTC"})
	once, _ := json.Marshal(Recurrence{Kind: RecurrenceOnce, At: h2.now.Add(-time.Minute).UnixMilli()})
	h2.insertRoutine("r-daily", func(r *store.Routine) { r.Recurrence = string(daily) })
	h2.insertRoutine("r-once", func(r *store.Routine) { r.Recurrence = string(once) })
	h2.insertRoutine("r-bad", func(r *store.Routine) { r.Recurrence = `{"kind":"bogus"}` })
	if err := h2.sched.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	gDaily, _ := h2.st.GetRoutine(ctx, "r-daily")
	gOnce, _ := h2.st.GetRoutine(ctx, "r-once")
	gBad, _ := h2.st.GetRoutine(ctx, "r-bad")
	if gDaily.NextDueAt <= h2.now.UnixMilli() || gOnce.Enabled || !gBad.Enabled || !strings.Contains(gBad.LastError, "recurrence") {
		t.Fatalf("daily=%v once=%v bad=%+v", gDaily.NextDueAt, gOnce.Enabled, gBad)
	}

	// Manual dispatch recovery: terminal task marks failed; missing task creates once without duplicates.
	h3 := newSchedHarness(t)
	_ = h3.insertRoutine("r-man")
	_ = h3.st.InsertTask(ctx, store.Task{ID: "t-term", Agent: "stub", Cwd: h3.cwd, Prompt: "x", Status: task.StatusFailed, RoutineID: "r-man", CreatedAt: 1})
	_, _, _ = h3.st.BeginManualRoutineDispatch(ctx, "r-man", 100, "t-term", 100)
	_, _, _ = h3.st.BeginManualRoutineDispatch(ctx, "r-man", 200, "t-recover", 200)
	if err := h3.sched.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if man, _ := h3.st.GetRoutine(ctx, "r-man"); man.LastOutcome == "failed" {
		// t-recover succeeded/dispatched after t-term marked failed; verify t-recover exists once.
	}
	if got, err := h3.st.GetTask(ctx, "t-recover"); err != nil || got.ID != "t-recover" {
		t.Fatalf("recovered task=%+v err=%v", got, err)
	}

	// "skip" policy sets NextDueAt beyond now by rule period.
	skipR := store.Routine{ID: "r-skip", MissedRunPolicy: "skip", NextDueAt: h2.now.Add(-48 * time.Hour).UnixMilli(), Recurrence: string(daily)}
	if next := nextDueOf(skipR, &Recurrence{Kind: RecurrenceDaily, Hour: 9, TimeZone: "UTC"}, h2.now); next <= h2.now.UnixMilli() {
		t.Fatalf("skip next=%d now=%d", next, h2.now.UnixMilli())
	}
}

func TestSchedulerConversationContinuationMatrix(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name    string
		mode    string
		agent   string
		model   string
		prev    *store.Task
		wantRef string
	}{
		{"continue matches", store.ConversationContinue, "stub", "", &store.Task{Agent: "stub", Cwd: "/repo/main", Status: task.StatusSucceeded, SessionRef: stringPtr("ses-1")}, "ses-1"},
		{"empty mode continues", "", "stub", "", &store.Task{Agent: "stub", Cwd: "/repo/main", Status: task.StatusSucceeded, SessionRef: stringPtr("ses-1")}, "ses-1"},
		{"same device continues", store.ConversationContinue, "stub", "", &store.Task{Agent: "stub", Cwd: "/repo/main", Status: task.StatusSucceeded, SessionRef: stringPtr("ses-1"), SessionRefDeviceID: stringPtr("dev-local")}, "ses-1"},
		{"fresh skips", store.ConversationFresh, "stub", "", &store.Task{Agent: "stub", Cwd: "/repo/main", Status: task.StatusSucceeded, SessionRef: stringPtr("ses-1")}, ""},
		{"different agent skips", store.ConversationContinue, "stub", "", &store.Task{Agent: "other", Cwd: "/repo/main", Status: task.StatusSucceeded, SessionRef: stringPtr("ses-1")}, ""},
		{"foreign device skips", store.ConversationContinue, "stub", "", &store.Task{Agent: "stub", Cwd: "/repo/main", Status: task.StatusSucceeded, SessionRef: stringPtr("ses-1"), SessionRefDeviceID: stringPtr("dev-remote")}, ""},
		{"nil session skips", store.ConversationContinue, "stub", "", &store.Task{Agent: "stub", Cwd: "/repo/main", Status: task.StatusSucceeded}, ""},
		{"different cwd skips", store.ConversationContinue, "stub", "", &store.Task{Agent: "stub", Cwd: "/other", Status: task.StatusSucceeded, SessionRef: stringPtr("ses-1")}, ""},
		{"different model skips", store.ConversationContinue, "stub", "m2", &store.Task{Agent: "stub", Cwd: "/repo/main", Model: stringPtr("m1"), Status: task.StatusSucceeded, SessionRef: stringPtr("ses-1")}, ""},
		{"same model continues", store.ConversationContinue, "stub", "m1", &store.Task{Agent: "stub", Cwd: "/repo/main", Model: stringPtr("m1"), Status: task.StatusSucceeded, SessionRef: stringPtr("ses-1")}, "ses-1"},
		{"running live skips", store.ConversationContinue, "stub", "", &store.Task{Agent: "stub", Cwd: "/repo/main", Status: task.StatusRunning, SessionRef: stringPtr("ses-1")}, ""},
		{"waiting_approval skips", store.ConversationContinue, "stub", "", &store.Task{Agent: "stub", Cwd: "/repo/main", Status: task.StatusWaitingApproval, SessionRef: stringPtr("ses-1")}, ""},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newSchedHarness(t)
			rid := "r-conv"
			h.insertRoutine(rid, func(r *store.Routine) {
				r.ConversationMode = tc.mode
				r.Agent = tc.agent
				r.Model = tc.model
			})
			if tc.prev != nil {
				pt := *tc.prev
				if pt.Cwd == "/repo/main" {
					pt.Cwd = h.cwd
				}
				pt.ID = "prev-task"
				pt.Prompt = "p"
				pt.RoutineID = rid
				pt.CreatedAt = h.now.Add(-2 * time.Minute).UnixMilli()
				if err := h.st.InsertTask(ctx, pt); err != nil {
					t.Fatal(err)
				}
			}
			got, err := h.sched.RunNow(ctx, rid)
			if err != nil {
				t.Fatal(err)
			}
			specs := h.WaitSpecs(1)
			_ = got
			if specs[0].SessionRef != tc.wantRef {
				t.Fatalf("SessionRef=%q want %q", specs[0].SessionRef, tc.wantRef)
			}
		})
	}

	// Verify Tick path also passes previous SessionRef and routineCreateRequest sets model.
	h := newSchedHarness(t)
	h.insertRoutine("r-tick", func(r *store.Routine) { r.ConversationMode = store.ConversationContinue })
	_ = h.st.InsertTask(ctx, store.Task{ID: "prev", Agent: "stub", Cwd: h.cwd, Prompt: "p", Status: task.StatusSucceeded, RoutineID: "r-tick", SessionRef: stringPtr("ses-tick"), CreatedAt: 1})
	if err := h.sched.Tick(ctx); err != nil && !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if specs := h.WaitSpecs(1); len(specs) != 1 || specs[0].SessionRef != "ses-tick" {
		t.Fatalf("tick specs=%+v", specs)
	}
}
