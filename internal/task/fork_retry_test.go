package task

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func TestRetryRewindsLastUserTurnAndRequiresTerminal(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
	tk := mustCreate(t, e, CreateRequest{Prompt: "first question"})
	waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

	e.putAdapter("claude-code", &fakeAdapter{events: successEvents()})
	mustFollowUp(t, e, tk.ID, "second question")
	waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

	e.putAdapter("claude-code", &fakeAdapter{events: successEvents()})
	retried, err := e.Retry(ctx, tk.ID, RetryRequest{})
	if err != nil || retried.EventEpoch != 1 {
		t.Fatalf("retried=%+v err=%v", retried, err)
	}
	waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
	var lastUser string
	for _, ev := range listEvents(t, st, tk.ID) {
		var m map[string]any
		if ev.Type == "message" && json.Unmarshal(ev.Payload, &m) == nil && (m["role"] == "user" || m["speaker"] == "user") {
			if tx := extractMessageText(m); tx != "" {
				lastUser = tx
			}
		}
	}
	if lastUser != "second question" {
		t.Fatalf("last user=%q", lastUser)
	}

	e2, _ := testEngine(t, 4, longRunningAdapter())
	running := mustCreate(t, e2, CreateRequest{Prompt: "long"})
	waitStatus(t, e2, running.ID, StatusRunning, 2*time.Second)
	if _, err := e2.Retry(ctx, running.ID, RetryRequest{}); !errors.Is(err, ErrNotTerminal) {
		t.Fatalf("want ErrNotTerminal, got %v", err)
	}
	mustCancel(t, e2, running.ID)
}

func TestRetryCheckpointRestoreModes(t *testing.T) {
	ctx := context.Background()
	t.Run("restores checkpoint before truncating events", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		rt := &fakeWorkspaceRuntime{}
		e.SetWorkspaceRuntime(rt)
		tk := mustCreate(t, e, CreateRequest{Prompt: "restore me", WorkspaceMode: workspace.ModeWorktree})
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

		before, origSeq := listEvents(t, st, tk.ID), firstUserSeq(t, st, tk.ID)
		rt.restore = func(_ context.Context, _ workspace.Metadata, taskID string, _ workspace.Checkpoint) error {
			if evs := listEvents(t, st, taskID); len(evs) != len(before) {
				t.Fatalf("restore saw truncated events: %d vs %d", len(evs), len(before))
			}
			return nil
		}
		e.putAdapter("claude-code", &fakeAdapter{events: successEvents()})
		if _, err := e.Retry(ctx, tk.ID, RetryRequest{}); err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		if restores, captures := rt.getRestores(), rt.getCaptures(); len(restores) != 1 || restores[0].CP.EventSeq != origSeq || len(captures) != 1 {
			t.Fatalf("restores=%+v captures=%d", restores, len(captures))
		}
		if cps, _ := st.ListCheckpoints(ctx, tk.ID); len(cps) != 1 || cps[0].EventSeq != origSeq {
			t.Fatalf("checkpoints=%+v want EventSeq=%d", cps, origSeq)
		}
	})

	for _, restoreFiles := range []*bool{nil, func() *bool { b := false; return &b }()} {
		name := "restore failure leaves events and checkpoints untouched"
		if restoreFiles != nil {
			name = "restore_files false skips restore"
		}
		t.Run(name, func(t *testing.T) {
			e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
			rt := &fakeWorkspaceRuntime{failRestore: workspace.ErrCheckpointUnavailable}
			e.SetWorkspaceRuntime(rt)
			tk := mustCreate(t, e, CreateRequest{Prompt: "restore", WorkspaceMode: workspace.ModeWorktree})
			waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
			beforeEvs := listEvents(t, st, tk.ID)
			beforeCPs, _ := st.ListCheckpoints(ctx, tk.ID)
			e.putAdapter("claude-code", &fakeAdapter{events: successEvents()})
			_, err := e.Retry(ctx, tk.ID, RetryRequest{RestoreFiles: restoreFiles})
			if restoreFiles == nil {
				afterCPs, _ := st.ListCheckpoints(ctx, tk.ID)
				if !errors.Is(err, workspace.ErrCheckpointUnavailable) || len(listEvents(t, st, tk.ID)) != len(beforeEvs) || len(afterCPs) != len(beforeCPs) {
					t.Fatalf("err=%v events=%d->%d", err, len(beforeEvs), len(listEvents(t, st, tk.ID)))
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
			if len(rt.getRestores()) != 0 {
				t.Fatalf("restores=%d want 0", len(rt.getRestores()))
			}
		})
	}
}

func TestNextTurnCreatesGenerationAfterRelease(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name, hostAgent     string
		orchestrated, retry bool
	}{
		{"retry without restore", "claude-code", false, true},
		{"direct follow-up", "claude-code", false, false},
		{"orchestrated follow-up", "kin", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			host, claudeW, codexW := &fakeAdapter{events: successEvents()}, &fakeAdapter{events: successEvents()}, &fakeAdapter{events: successEvents()}
			e, st := testEngineWithAdapters(t, 1, map[string]adapter.Adapter{"kin": host, "claude-code": claudeW, "codex": codexW})
			rt := &fakeWorkspaceRuntime{}
			if tc.retry {
				rt.failRestore = workspace.ErrCheckpointUnavailable
			}
			e.SetWorkspaceRuntime(rt)
			tk := mustCreate(t, e, CreateRequest{Agent: tc.hostAgent, Cwd: t.TempDir(), Prompt: "first", WorkspaceMode: workspace.ModeWorktree})
			waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
			releaseTaskWorkspace(t, st, tk.ID)

			nextAd := &fakeAdapter{events: successEvents()}
			if !tc.orchestrated {
				e.putAdapter("claude-code", nextAd)
			}
			if tc.retry {
				f := false
				if _, err := e.Retry(ctx, tk.ID, RetryRequest{RestoreFiles: &f}); err != nil {
					t.Fatal(err)
				}
			} else if tc.orchestrated {
				mustFollowUp(t, e, tk.ID, "@claude inspect auth @codex inspect storage")
			} else {
				mustFollowUp(t, e, tk.ID, "continue")
			}
			waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
			current, err := st.GetCurrentWorkspace(ctx, tk.ID)
			if err != nil || current.Generation != 2 || current.State != store.WorkspaceActive {
				t.Fatalf("workspace=%+v err=%v", current, err)
			}
			if tc.retry && (len(rt.getRestores()) != 0 || len(rt.getTreeRestores()) != 0) {
				t.Fatal("restore_files=false performed restores")
			}
			if !tc.orchestrated {
				if got := nextAd.startedSpecs()[0].Cwd; got != current.ExecutionCwd {
					t.Fatalf("cwd=%q want %q", got, current.ExecutionCwd)
				}
				return
			}
			for _, worker := range []*fakeAdapter{claudeW, codexW} {
				sp := worker.startedSpecs()[0]
				if sp.Cwd != current.ExecutionCwd || sp.RunMeta.WorkspaceID != current.ID ||
					sp.RunMeta.WorkspaceAccess != adapter.AccessSourceReadOnly || sp.RunMeta.Generation != current.Generation ||
					sp.RunMeta.WorkspaceExecutionID != current.RequestedExecutionID || sp.Execution.ID == sp.RunMeta.WorkspaceExecutionID {
					t.Fatalf("worker spec=%+v current=%+v", sp, current)
				}
			}
		})
	}
}

func TestOrchestratedWorkspaceCompletionLifecycle(t *testing.T) {
	ctx := context.Background()
	completeOnStart := func(e *Engine, worker *fakeAdapter, taskID string) {
		worker.mu.Lock()
		worker.onStart = func(spec adapter.TaskSpec) {
			if _, err := e.CompleteWorkspace(context.Background(), WorkspaceIntentRequest{
				TaskID: taskID, ExecutionID: spec.RunMeta.WorkspaceExecutionID, Agent: spec.Execution.Agent,
			}); err != nil {
				t.Errorf("complete workspace: %v", err)
			}
		}
		worker.mu.Unlock()
	}

	t.Run("finalizes before task success", func(t *testing.T) {
		worker := &fakeAdapter{events: successEvents()}
		e, st := testEngineWithAdapters(t, 1, map[string]adapter.Adapter{"kin": &fakeAdapter{events: successEvents()}, "claude-code": worker})
		rt := &fakeWorkspaceRuntime{}
		e.SetWorkspaceRuntime(rt)
		tk := mustCreate(t, e, CreateRequest{Agent: "kin", Cwd: t.TempDir(), Prompt: "first", WorkspaceMode: workspace.ModeWorktree})
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

		completeOnStart(e, worker, tk.ID)
		mustFollowUp(t, e, tk.ID, "@claude edit the workspace")
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		if _, err := st.GetCurrentWorkspace(ctx, tk.ID); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("workspace remained current: %v", err)
		}
		if gens, _ := st.ListTaskWorkspaces(ctx, tk.ID); len(gens) != 1 || gens[0].State != store.WorkspaceReleased || rt.getFFCalls() != 1 {
			t.Fatalf("generations=%+v ff=%d", gens, rt.getFFCalls())
		}
	})

	t.Run("finalizes before interrupting follow-up", func(t *testing.T) {
		started := make(chan adapter.TaskSpec, 1)
		worker := &fakeAdapter{startFn: func(ctx context.Context, spec adapter.TaskSpec, _ int) (adapter.RunHandle, error) {
			select {
			case started <- spec:
			default:
			}
			ch := make(chan adapter.Event)
			h := &fakeHandle{ch: ch, cancelCh: make(chan struct{})}
			go func() {
				defer close(ch)
				select {
				case <-h.cancelCh:
				case <-ctx.Done():
				case <-time.After(10 * time.Second):
				}
			}()
			return h, nil
		}}
		e, st := testEngineWithAdapters(t, 1, map[string]adapter.Adapter{"kin": &fakeAdapter{events: successEvents()}, "claude-code": worker})
		e.SetWorkspaceRuntime(&fakeWorkspaceRuntime{})
		tk := mustCreate(t, e, CreateRequest{Agent: "kin", Cwd: t.TempDir(), Prompt: "first", WorkspaceMode: workspace.ModeWorktree})
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		mustFollowUp(t, e, tk.ID, "@claude edit")
		spec := <-started
		if _, err := e.CompleteWorkspace(ctx, WorkspaceIntentRequest{TaskID: tk.ID, ExecutionID: spec.RunMeta.WorkspaceExecutionID, Agent: spec.Execution.Agent}); err != nil {
			t.Fatal(err)
		}
		mustFollowUpWith(t, e, tk.ID, FollowUpRequest{Prompt: "continue after integration", Interrupt: true})
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		if gens, _ := st.ListTaskWorkspaces(ctx, tk.ID); len(gens) != 2 || gens[0].State != store.WorkspaceReleased || gens[1].State != store.WorkspaceActive {
			t.Fatalf("generations=%+v", gens)
		}
	})

	t.Run("follow-up during finalization is queued and delivered", func(t *testing.T) {
		worker := &fakeAdapter{events: successEvents()}
		e, st := testEngineWithAdapters(t, 1, map[string]adapter.Adapter{"kin": &fakeAdapter{events: successEvents()}, "claude-code": worker})
		rt := &fakeWorkspaceRuntime{finalizeStarted: make(chan struct{}), finalizeRelease: make(chan struct{})}
		e.SetWorkspaceRuntime(rt)
		tk := mustCreate(t, e, CreateRequest{Agent: "kin", Cwd: t.TempDir(), Prompt: "first", WorkspaceMode: workspace.ModeWorktree})
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

		completeOnStart(e, worker, tk.ID)
		mustFollowUp(t, e, tk.ID, "@claude edit")
		<-rt.finalizeStarted
		mustFollowUp(t, e, tk.ID, "arrived during finalization")
		if q, _ := st.ListPendingPrompts(ctx, tk.ID); len(q) != 1 || q[0].Prompt != "arrived during finalization" {
			t.Fatalf("queue=%+v", q)
		}
		close(rt.finalizeRelease)
		waitCond(t, 3*time.Second, "queued message not delivered", func() bool {
			got, err := st.GetTask(ctx, tk.ID)
			return err == nil && got.Status == StatusSucceeded && strings.Contains(got.Prompt, "arrived during finalization")
		})
		if left, _ := st.ListPendingPrompts(ctx, tk.ID); len(left) != 0 {
			t.Fatalf("queue=%+v", left)
		}
	})
}

func TestForkCopiesPrefixAndIsolatedWorkspace(t *testing.T) {
	ctx := context.Background()
	t.Run("copies prefix and branches with new prompt", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		src := mustCreate(t, e, CreateRequest{Prompt: "root prompt"})
		waitStatus(t, e, src.ID, StatusSucceeded, 3*time.Second)
		evs, userSeq := listEvents(t, st, src.ID), firstUserSeq(t, st, src.ID)

		forked, err := e.Fork(ctx, src.ID, ForkRequest{FromSeq: userSeq})
		if err != nil || forked.ID == src.ID || forked.Status != StatusSucceeded || len(listEvents(t, st, forked.ID)) < 1 || len(listEvents(t, st, src.ID)) != len(evs) {
			t.Fatalf("forked=%+v err=%v", forked, err)
		}
		e.putAdapter("claude-code", &fakeAdapter{events: successEvents()})
		forked2, err := e.Fork(ctx, src.ID, ForkRequest{FromSeq: userSeq, Prompt: "branch question"})
		if err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, forked2.ID, StatusSucceeded, 3*time.Second)
		if userEventsNaming(t, st, forked2.ID, "branch question") != 1 {
			t.Fatal("forked task missing new prompt")
		}
	})

	for _, missingCP := range []bool{false, true} {
		name := "isolated fork prepares workspace from checkpoint"
		if missingCP {
			name = "isolated fork requires checkpoint"
		}
		t.Run(name, func(t *testing.T) {
			e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
			rt := &fakeWorkspaceRuntime{}
			if missingCP {
				rt.failCapture = workspace.ErrSnapshotTooLarge
			}
			e.SetWorkspaceRuntime(rt)
			src := mustCreate(t, e, CreateRequest{Prompt: "root prompt", WorkspaceMode: workspace.ModeWorktree})
			waitStatus(t, e, src.ID, StatusSucceeded, 3*time.Second)
			userSeq := firstUserSeq(t, st, src.ID)
			beforeTasks, _ := st.ListTasks(ctx, store.ListTasksOpts{Scope: store.Unscoped()})

			forked, err := e.Fork(ctx, src.ID, ForkRequest{FromSeq: userSeq})
			forks := rt.getForks()
			if missingCP {
				afterTasks, _ := st.ListTasks(ctx, store.ListTasksOpts{Scope: store.Unscoped()})
				if !errors.Is(err, workspace.ErrCheckpointUnavailable) || len(forks) != 0 || len(afterTasks) != len(beforeTasks) {
					t.Fatalf("err=%v forks=%d tasks=%d->%d", err, len(forks), len(beforeTasks), len(afterTasks))
				}
				return
			}
			if err != nil || forked.WorkspaceMode != string(workspace.ResolvedWorktree) ||
				len(forks) != 1 || forks[0].CP.TaskID != src.ID || forks[0].CP.EventSeq != userSeq {
				t.Fatalf("forked=%+v err=%v forks=%+v", forked, err, forks)
			}
			if cps, _ := st.ListCheckpoints(ctx, forked.ID); len(cps) == 0 {
				t.Fatal("missing owned checkpoint")
			}
			if ws, err := st.GetCurrentWorkspace(ctx, forked.ID); err != nil || ws.Generation != 1 || ws.State != store.WorkspaceActive {
				t.Fatalf("workspace=%+v err=%v", ws, err)
			}
		})
	}
}

func TestRestoreWorkspace(t *testing.T) {
	ctx := context.Background()
	t.Run("restores initial checkpoint and released generation", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		rt := &fakeWorkspaceRuntime{}
		e.SetWorkspaceRuntime(rt)
		tk := mustCreate(t, e, CreateRequest{Prompt: "restore me", WorkspaceMode: workspace.ModeWorktree})
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		e.putAdapter("claude-code", &fakeAdapter{events: successEvents()})
		mustFollowUp(t, e, tk.ID, "again")
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		cps, _ := st.ListCheckpoints(ctx, tk.ID)
		initial := cps[0]
		rt.mu.Lock()
		rt.restores = nil
		rt.mu.Unlock()

		if _, err := e.RestoreWorkspace(ctx, tk.ID, 0); err != nil {
			t.Fatal(err)
		}
		if restores := rt.getRestores(); len(restores) != 1 || restores[0].CP.EventSeq != initial.EventSeq {
			t.Fatalf("restores=%+v want seq %d", restores, initial.EventSeq)
		}
		var foundEv bool
		for _, ev := range listEvents(t, st, tk.ID) {
			var p map[string]any
			if ev.Type == "workspace_restored" && json.Unmarshal(ev.Payload, &p) == nil && int(p["event_seq"].(float64)) == initial.EventSeq {
				foundEv = true
			}
		}
		if got, _ := e.Get(ctx, tk.ID); !foundEv || got.Status != StatusSucceeded {
			t.Fatalf("foundEv=%v status=%s", foundEv, got.Status)
		}
		releaseTaskWorkspace(t, st, tk.ID)
		if _, err := e.RestoreWorkspace(ctx, tk.ID, initial.EventSeq); err != nil {
			t.Fatalf("restore from released: %v", err)
		}
		if cur, err := st.GetCurrentWorkspace(ctx, tk.ID); err != nil || cur.Generation != 2 || cur.State != store.WorkspaceActive {
			t.Fatalf("restored workspace=%+v err=%v", cur, err)
		}
	})

	t.Run("guards and failure handling", func(t *testing.T) {
		e, _ := testEngine(t, 4, longRunningAdapter())
		e.SetWorkspaceRuntime(&fakeWorkspaceRuntime{})
		running := mustCreate(t, e, CreateRequest{Prompt: "running", WorkspaceMode: workspace.ModeWorktree})
		if _, err := e.RestoreWorkspace(ctx, running.ID, 0); !errors.Is(err, ErrConflict) {
			t.Fatalf("want ErrConflict, got %v", err)
		}
		mustCancel(t, e, running.ID)

		e2, st2 := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		shared := mustCreate(t, e2, CreateRequest{Prompt: "shared", WorkspaceMode: workspace.ModeShared})
		waitStatus(t, e2, shared.ID, StatusSucceeded, 3*time.Second)
		if _, err := e2.RestoreWorkspace(ctx, shared.ID, 0); !errors.Is(err, workspace.ErrNotIsolated) {
			t.Fatalf("want ErrNotIsolated, got %v", err)
		}

		rt := &fakeWorkspaceRuntime{failRestore: workspace.ErrCheckpointUnavailable}
		e2.SetWorkspaceRuntime(rt)
		iso := mustCreate(t, e2, CreateRequest{Prompt: "restore fail", WorkspaceMode: workspace.ModeWorktree})
		waitStatus(t, e2, iso.ID, StatusSucceeded, 3*time.Second)
		rt.failRestore = errors.New("git boom")
		before := listEvents(t, st2, iso.ID)
		if _, err := e2.RestoreWorkspace(ctx, iso.ID, 0); err == nil {
			t.Fatal("expected restore error")
		}
		if got, _ := e2.Get(ctx, iso.ID); len(listEvents(t, st2, iso.ID)) != len(before) || got.Status != StatusSucceeded {
			t.Fatal("state mutated on failed restore")
		}

		rt3 := &fakeWorkspaceRuntime{}
		target := checkpointRestoreTarget{meta: workspace.Metadata{Mode: workspace.ResolvedWorktree, Generation: 2, Root: "/tmp/task-g2"}, workspaceID: "task:g2"}
		if err := (&Engine{workspace: rt3}).restoreCheckpointIntoTarget(ctx, "task", target, store.TaskCheckpoint{TaskID: "task", WorkspaceID: "task:g1", HeadOID: "old-head", TreeOID: "old-tree"}); err != nil {
			t.Fatal(err)
		}
		if len(rt3.getTreeRestores()) != 1 || len(rt3.getRestores()) != 0 {
			t.Fatalf("tree=%d hard=%d", len(rt3.getTreeRestores()), len(rt3.getRestores()))
		}
	})
}

func seedRetryTask(t *testing.T, st *store.Store, id, agentID, cwd, wsMode string) store.Event {
	t.Helper()
	insertTask(t, st, store.Task{ID: id, Title: "retry", Agent: agentID, Cwd: cwd, Prompt: "before", Status: StatusFailed, WorkspaceMode: wsMode})
	ev, err := st.AppendEvent(context.Background(), id, "message", json.RawMessage(`{"role":"user"}`))
	if err != nil {
		t.Fatal(err)
	}
	return ev
}

func seedRetryRestoreIntent(t *testing.T, st *store.Store) store.RetryRestoreIntent {
	t.Helper()
	ctx := context.Background()
	src, phys := t.TempDir(), t.TempDir()
	const id = "01RECOVERRETRY00000000001"
	ev := seedRetryTask(t, st, id, "claude-code", src, string(workspace.ResolvedWorktree))
	now := store.NowMilli()
	ws := store.WorkspaceGeneration{
		ID: id + ":g1", TaskID: id, Generation: 1, State: store.WorkspaceActive, SourceRoot: src, Scope: ".",
		TargetBranch: "main", WorkspaceBranch: "kin/task/retry/g1", PhysicalRoot: phys, ExecutionCwd: phys, BaseOID: "base", CreatedAt: now, UpdatedAt: now,
	}
	if _, err := st.InsertWorkspaceAsCurrent(ctx, ws); err != nil {
		t.Fatal(err)
	}
	intent := store.RetryRestoreIntent{
		TaskID: id, RestoreFiles: true, FromSeq: ev.Seq, Prompt: "after",
		UserPayload:        json.RawMessage(`{"role":"user","content":[{"type":"text","text":"after"}]}`),
		Checkpoint:         store.TaskCheckpoint{TaskID: id, EventSeq: ev.Seq, HeadOID: "desired-head", TreeOID: "desired-tree", CreatedAt: now, WorkspaceID: ws.ID},
		RollbackCheckpoint: store.TaskCheckpoint{TaskID: id, HeadOID: "rollback-head", TreeOID: "rollback-tree", CreatedAt: now, WorkspaceID: ws.ID},
		Target:             ws,
	}
	if err := st.BeginRetryRestore(ctx, intent); err != nil {
		t.Fatal(err)
	}
	return intent
}

func TestRecoverRetryRestoreIntents(t *testing.T) {
	ctx := context.Background()
	for _, preRestore := range []bool{false, true} {
		name := "rolls forward"
		if preRestore {
			name = "repeats restore idempotently"
		}
		t.Run(name, func(t *testing.T) {
			e, st := testEngine(t, 1, &fakeAdapter{events: successEvents()})
			rt := &fakeWorkspaceRuntime{}
			e.SetWorkspaceRuntime(rt)
			intent := seedRetryRestoreIntent(t, st)
			if preRestore {
				_ = rt.Restore(ctx, workspaceGenerationMetadata(intent.Target), intent.TaskID, runtimeCheckpoint(intent.Checkpoint))
			}
			if err := e.Recover(ctx); err != nil {
				t.Fatal(err)
			}
			if recovered := waitStatus(t, e, intent.TaskID, StatusSucceeded, 2*time.Second); recovered.EventEpoch != 1 {
				t.Fatalf("recovered=%+v", recovered)
			}
			if _, err := st.GetRetryRestoreIntent(ctx, intent.TaskID); !errors.Is(err, store.ErrNotFound) {
				t.Fatalf("intent remained: %v", err)
			}
			wantCount := 1
			if preRestore {
				wantCount = 2
			}
			if restores := rt.getRestores(); len(restores) != wantCount || restores[0].CP.TreeOID != intent.Checkpoint.TreeOID {
				t.Fatalf("restores=%+v want %d", restores, wantCount)
			}
		})
	}

	t.Run("prepares new generation and fails closed on restore error", func(t *testing.T) {
		e, st := testEngine(t, 1, &fakeAdapter{gate: make(chan struct{})})
		rt := &fakeWorkspaceRuntime{}
		e.SetWorkspaceRuntime(rt)
		const id = "01RECOVERRETRYNEW000000001"
		ev := seedRetryTask(t, st, id, "claude-code", "/repo", string(workspace.ResolvedWorktree))
		now := store.NowMilli()
		if err := st.BeginRetryRestore(ctx, store.RetryRestoreIntent{
			TaskID: id, RestoreFiles: true, FromSeq: ev.Seq, Prompt: "after", UserPayload: json.RawMessage(`{"role":"user"}`),
			Checkpoint:  store.TaskCheckpoint{TaskID: id, EventSeq: ev.Seq, HeadOID: "old-head", TreeOID: "old-tree", CreatedAt: now},
			Target:      store.WorkspaceGeneration{ID: id + ":g1", TaskID: id, Generation: 1, State: store.WorkspaceProvisioning, SourceRoot: "/repo", Scope: ".", TargetBranch: "main", BaseOID: strings.Repeat("d", 40), CreatedAt: now, UpdatedAt: now},
			TargetIsNew: true,
		}); err != nil {
			t.Fatal(err)
		}
		if err := e.Recover(ctx); err != nil {
			t.Fatal(err)
		}
		if cur, err := st.GetCurrentWorkspace(ctx, id); err != nil || cur.State != store.WorkspaceActive || cur.PhysicalRoot == "" || len(rt.getTreeRestores()) != 1 {
			t.Fatalf("workspace=%+v err=%v treeRestores=%d", cur, err, len(rt.getTreeRestores()))
		}

		e2, st2 := testEngine(t, 1, &fakeAdapter{events: successEvents()})
		e2.SetWorkspaceRuntime(&fakeWorkspaceRuntime{failRestore: errors.New("restore unavailable")})
		intent := seedRetryRestoreIntent(t, st2)
		if err := e2.Recover(ctx); err == nil {
			t.Fatal("expected recovery failure")
		}
		if tk, _ := st2.GetTask(ctx, intent.TaskID); tk.Status != StatusRetrying {
			t.Fatalf("status=%q want retrying", tk.Status)
		}
		if _, err := st2.GetRetryRestoreIntent(ctx, intent.TaskID); err != nil {
			t.Fatal(err)
		}
		if _, err := e2.Cancel(ctx, intent.TaskID); !errors.Is(err, ErrConflict) {
			t.Fatalf("cancel=%v", err)
		}
		if err := e2.Delete(ctx, intent.TaskID); !errors.Is(err, ErrConflict) {
			t.Fatalf("delete=%v", err)
		}
		if _, err := e2.FollowUp(ctx, intent.TaskID, "new"); !errors.Is(err, ErrConflict) {
			t.Fatalf("followUp=%v", err)
		}
	})

	t.Run("conversation retry clears kin session, consumes marker, and ignores canceled ctx", func(t *testing.T) {
		e, st := testEngineWithAdapters(t, 1, map[string]adapter.Adapter{"kin": &fakeAdapter{gate: make(chan struct{})}})
		const id = "01RECOVERCONVRETRY0000001"
		ev := seedRetryTask(t, st, id, "kin", t.TempDir(), "")
		_ = st.ReplaceKinMessages(ctx, id, []store.KinMessage{{Role: "user", Content: "discarded"}})
		_ = st.BeginRetryRestore(ctx, store.RetryRestoreIntent{TaskID: id, FromSeq: ev.Seq, Prompt: "after", UserPayload: json.RawMessage(`{"role":"user"}`)})
		if _, err := st.CompleteRetryRestore(ctx, id); err != nil {
			t.Fatal(err)
		}
		if orphaned, err := st.FailOrphaned(ctx); err != nil || len(orphaned) != 0 {
			t.Fatalf("orphaned=%v err=%v", orphaned, err)
		}
		if err := e.Recover(ctx); err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, id, StatusRunning, 2*time.Second)
		if msgs, _ := st.LoadKinMessages(ctx, id); len(msgs) != 0 {
			t.Fatalf("stale kin transcript=%+v", msgs)
		}
		if _, err := st.GetRetryRestoreIntent(ctx, id); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("intent survived start: %v", err)
		}

		// Finish consumes queued retry intent.
		e2, st2 := testEngine(t, 1, &fakeAdapter{events: successEvents()})
		const id2 = "01CANCELRETRY000000000001"
		ev2 := seedRetryTask(t, st2, id2, "claude-code", t.TempDir(), "")
		intent2 := store.RetryRestoreIntent{TaskID: id2, FromSeq: ev2.Seq, Prompt: "after", UserPayload: json.RawMessage(`{"role":"user"}`)}
		_ = st2.BeginRetryRestore(ctx, intent2)
		res, _ := st2.CompleteRetryRestore(ctx, id2)
		if _, err := e2.finish(ctx, id2, StatusCanceled, nil, nil); !errors.Is(err, store.ErrConflict) {
			t.Fatalf("stale finish=%v", err)
		}
		if _, err := e2.finishQueued(ctx, id2, StatusCanceled, nil, nil); err != nil {
			t.Fatal(err)
		}
		if _, err := st2.GetRetryRestoreIntent(ctx, id2); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("intent survived finishQueued: %v", err)
		}
		intent2.FromSeq, intent2.ExpectedEventEpoch = res.UserEvent.Seq, res.Task.EventEpoch
		if err := st2.BeginRetryRestore(ctx, intent2); err != nil {
			t.Fatalf("next retry blocked: %v", err)
		}

		// Canceled HTTP ctx still clears kin transcript on publish.
		e3, st3 := testEngineWithAdapters(t, 1, map[string]adapter.Adapter{"kin": &fakeAdapter{gate: make(chan struct{})}})
		const id3 = "01RETRYDISCONNECT000000001"
		tk3 := store.Task{ID: id3, Title: "retry", Agent: "kin", Cwd: t.TempDir(), Prompt: "after", Status: StatusQueued, CreatedAt: store.NowMilli(), EventEpoch: 1}
		insertTask(t, st3, tk3)
		_ = st3.ReplaceKinMessages(ctx, id3, []store.KinMessage{{Role: "user", Content: "discarded"}})
		dead, cancel := context.WithCancel(ctx)
		cancel()
		if err := e3.publishCompletedRetry(dead, store.RetryMutationResult{
			Task: tk3, UserEvent: store.Event{TaskID: id3, EventEpoch: 1, Seq: 1, Type: "message", Payload: json.RawMessage(`{"role":"user"}`)},
		}, false, true); err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e3, id3, StatusRunning, 2*time.Second)
		if msgs, _ := st3.LoadKinMessages(ctx, id3); len(msgs) != 0 {
			t.Fatalf("stale kin transcript=%+v", msgs)
		}
	})
}
