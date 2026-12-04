package task

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func insertWorkspaceGen(t *testing.T, st *store.Store, ws store.WorkspaceGeneration, current bool) {
	t.Helper()
	ctx := context.Background()
	if current {
		if _, err := st.InsertWorkspaceAsCurrent(ctx, ws); err != nil {
			t.Fatal(err)
		}
		return
	}
	if err := st.InsertWorkspace(ctx, ws); err != nil {
		t.Fatal(err)
	}
	if err := st.SetCurrentWorkspace(ctx, ws.TaskID, ws.ID); err != nil {
		t.Fatal(err)
	}
}

func finalizingTask(t *testing.T, e *Engine, st *store.Store, id string) store.Task {
	t.Helper()
	tk := store.Task{ID: id, Title: "finalizing", Agent: "claude-code", Cwd: "/tmp", Prompt: "alpha", Status: StatusRunning, CreatedAt: store.NowMilli()}
	insertTask(t, st, tk)
	e.mu.Lock()
	e.workspaceCommitting[tk.ID] = "execution-1"
	e.workspaceCommitSettles[tk.ID] = true
	e.mu.Unlock()
	return tk
}

func waitForDeliveredPrompt(t *testing.T, st *store.Store, ad *fakeAdapter, id, text string) {
	t.Helper()
	specs := waitForStarts(t, ad, 1, 2*time.Second)
	if !strings.Contains(specs[0].Prompt, text) {
		t.Fatalf("prompt=%q want %q", specs[0].Prompt, text)
	}
	waitCond(t, 2*time.Second, "delivered turn did not finish", func() bool {
		got, err := st.GetTask(context.Background(), id)
		return err == nil && got.Status == StatusSucceeded && strings.Contains(got.Prompt, text)
	})
	if ad.startCount() != 1 {
		t.Fatalf("starts=%d want 1", ad.startCount())
	}
	if left, err := st.ListPendingPrompts(context.Background(), id); err != nil || len(left) != 0 {
		t.Fatalf("queue=%+v err=%v", left, err)
	}
}

func TestEngineRequestWorkspace(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t)
	bus := NewBus()
	eng := NewEngine(s, nil, bus, 1)
	eng.SetWorkspaceRuntime(&fakeWorkspaceRuntime{})
	const id = "01REQWSP00000000000000001"
	insertTask(t, s, store.Task{ID: id, Status: StatusRunning, WorkspacePolicy: "auto"})
	userEvent, _, err := s.AppendUserEventWithTurnWorkspace(ctx, id, json.RawMessage(`{"role":"user","content":[{"type":"text","text":"edit"}]}`), store.TaskTurnWorkspace{Access: "source_read_only"})
	if err != nil {
		t.Fatal(err)
	}
	sub := bus.Subscribe()
	defer bus.Unsubscribe(sub)

	updated, err := eng.RequestWorkspace(ctx, WorkspaceIntentRequest{TaskID: id, ExecutionID: "exec-1", Agent: "claude-code"})
	if err != nil {
		t.Fatalf("request workspace: %v", err)
	}
	if updated.State != store.WorkspaceReady || updated.WorkspaceBranch == "" || updated.BaseOID == "" ||
		updated.RequestedExecutionID != "exec-1" || updated.RequestedUserEventSeq != userEvent.Seq {
		t.Fatalf("updated=%+v", updated)
	}
	if turn, err := s.GetTurnWorkspace(ctx, id, userEvent.Seq); err != nil || turn.WorkspaceID == nil || *turn.WorkspaceID != updated.ID || turn.Access != "writable" {
		t.Fatalf("turn=%+v err=%v", turn, err)
	}
	if cp, err := s.GetCheckpointForWorkspace(ctx, id, userEvent.Seq, updated.ID); err != nil || cp.EventSeq != userEvent.Seq || cp.WorkspaceID != updated.ID {
		t.Fatalf("cp=%+v err=%v", cp, err)
	}
	gotEvents := map[string]bool{}
	for len(gotEvents) < 2 {
		select {
		case msg := <-sub:
			if msg.Kind == "event" {
				gotEvents[msg.Data.(store.Event).Type] = true
			}
		case <-time.After(time.Second):
			t.Fatalf("workspace events=%+v", gotEvents)
		}
	}
	if !gotEvents["workspace_provisioning"] || !gotEvents["workspace_ready"] {
		t.Fatalf("workspace events=%+v", gotEvents)
	}
	if _, err := eng.RequestWorkspace(ctx, WorkspaceIntentRequest{TaskID: "nonexistent", ExecutionID: "exec-1"}); err == nil {
		t.Fatal("expected error for nonexistent task")
	}
}

func TestEngineCompleteWorkspace(t *testing.T) {
	ctx := context.Background()
	for i, tc := range []struct {
		name      string
		ws        store.WorkspaceGeneration
		reqExecID string
		wantErr   error
		anyErr    bool
		wantState store.WorkspaceState
	}{
		{"active transitions to finalizing", store.WorkspaceGeneration{Generation: 1, State: store.WorkspaceActive, SourceRoot: "/repo", Scope: "."}, "exec-1", nil, false, store.WorkspaceFinalizing},
		{"non-active provisioning rejected", store.WorkspaceGeneration{Generation: 1, State: store.WorkspaceProvisioning, SourceRoot: "/repo", Scope: "."}, "exec-1", nil, true, ""},
		{"stale execution rejected", store.WorkspaceGeneration{Generation: 1, State: store.WorkspaceActive, SourceRoot: "/source", Scope: ".", RequestedExecutionID: "execution-b"}, "execution-a", ErrConflict, false, store.WorkspaceActive},
		{"merge blocked clears snapshot on retry", store.WorkspaceGeneration{Generation: 1, State: store.WorkspaceMergeBlocked, SourceRoot: "/source", Scope: ".", TargetBranch: "main", WorkspaceBranch: "kin/task/g1", PhysicalRoot: "/worktree", ExecutionCwd: "/worktree", BaseOID: "base", ReviewBaseOID: "old-review", FinalHeadOID: "old-head", FinalTreeOID: "old-tree", CompletedExecutionID: "old-exec", FailureReason: "conflict"}, "new-exec", nil, false, store.WorkspaceFinalizing},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := openTestStore(t)
			eng := NewEngine(s, nil, NewBus(), 1)
			eng.SetWorkspaceRuntime(&fakeWorkspaceRuntime{})
			taskID := "01CMPWSP0000000000000000" + string(rune('1'+i))
			insertTask(t, s, store.Task{ID: taskID, Status: StatusRunning, WorkspacePolicy: "auto"})
			tc.ws.ID, tc.ws.TaskID, tc.ws.CreatedAt, tc.ws.UpdatedAt = taskID+":g1", taskID, 1000, 1000
			insertWorkspaceGen(t, s, tc.ws, true)

			got, err := eng.CompleteWorkspace(ctx, WorkspaceIntentRequest{TaskID: taskID, ExecutionID: tc.reqExecID})
			if tc.wantErr != nil || tc.anyErr {
				if err == nil || (tc.wantErr != nil && !errors.Is(err, tc.wantErr)) {
					t.Fatalf("err=%v want %v", err, tc.wantErr)
				}
				if tc.wantState != "" {
					if stored, _ := s.GetWorkspace(ctx, tc.ws.ID); stored.State != tc.wantState {
						t.Fatalf("state=%q want %q", stored.State, tc.wantState)
					}
				}
				return
			}
			if err != nil || got.State != tc.wantState || got.ReviewBaseOID != "" || got.FinalHeadOID != "" || got.FinalTreeOID != "" || got.FailureReason != "" {
				t.Fatalf("got=%+v err=%v", got, err)
			}
		})
	}
}

func TestWorkspaceFinalizationCommitWindow(t *testing.T) {
	ctx := context.Background()
	t.Run("cancel rejects after commit point", func(t *testing.T) {
		st := openTestStore(t)
		eng := NewEngine(st, nil, NewBus(), 1)
		const id = "01COMMITPOINT0000000000001"
		insertTask(t, st, store.Task{ID: id, Status: StatusRunning})
		eng.mu.Lock()
		eng.workspaceCommitting[id] = "execution-1"
		eng.mu.Unlock()
		if _, err := eng.Cancel(ctx, id); !errors.Is(err, ErrConflict) {
			t.Fatalf("cancel=%v want ErrConflict", err)
		}
		if got, _ := st.GetTask(ctx, id); got.Status != StatusRunning {
			t.Fatalf("status=%s", got.Status)
		}
	})

	t.Run("follow-up queued and interrupt refused during finalization", func(t *testing.T) {
		ad := &fakeAdapter{events: successEvents()}
		e, st := testEngine(t, 4, ad)
		tk := finalizingTask(t, e, st, "01FINALIZEWIN000000000001")
		if _, err := e.FollowUpWith(ctx, tk.ID, FollowUpRequest{Prompt: "stop", Interrupt: true}); !errors.Is(err, ErrConflict) {
			t.Fatalf("interrupt=%v want ErrConflict", err)
		}
		mustFollowUp(t, e, tk.ID, "beta")
		if q, _ := st.ListPendingPrompts(ctx, tk.ID); len(q) != 1 || q[0].Prompt != "beta" {
			t.Fatalf("queue=%+v", q)
		}
		if got, _ := st.GetTask(ctx, tk.ID); got.Status != StatusRunning || ad.startCount() != 0 {
			t.Fatalf("task=%+v starts=%d", got, ad.startCount())
		}
	})

	for _, finishFirst := range []bool{false, true} {
		name := "queued during finalization delivered when finalization ends"
		if finishFirst {
			name = "queued after run finish delivered when finalization ends"
		}
		t.Run(name, func(t *testing.T) {
			ad := &fakeAdapter{events: successEvents()}
			e, st := testEngine(t, 4, ad)
			tk := finalizingTask(t, e, st, "01FINALIZEDELIV00000000"+map[bool]string{false: "1", true: "2"}[finishFirst])
			e.mu.Lock()
			e.activeRuns[tk.ID] = "execution-1"
			e.mu.Unlock()
			if !finishFirst {
				mustFollowUp(t, e, tk.ID, "beta")
			}
			if _, err := e.finishRun(ctx, tk.ID, "execution-1", StatusSucceeded, nil, nil); err != nil {
				t.Fatal(err)
			}
			if finishFirst {
				mustFollowUp(t, e, tk.ID, "beta")
				if ad.startCount() != 0 {
					t.Fatalf("starts=%d while committing", ad.startCount())
				}
			}
			e.clearWorkspaceCompletion(tk.ID, "execution-1")
			e.settlePromptsQueuedDuringFinalization(ctx, tk.ID, "", 0)
			waitForDeliveredPrompt(t, st, ad, tk.ID, "beta")
		})
	}

	t.Run("interrupted turn failing finalize reports queued prompts", func(t *testing.T) {
		firstRelease, firstResult := make(chan struct{}), make(chan struct{})
		e, st := testEngine(t, 4, overlappingRunAdapter(firstRelease, firstResult, make(chan struct{})))
		started, release := make(chan struct{}), make(chan struct{})
		e.SetWorkspaceRuntime(&fakeWorkspaceRuntime{
			inspectFinalizableFn: func(ctx context.Context, _ workspace.Metadata) (workspace.FinalizeInspection, error) {
				close(started)
				select {
				case <-release:
				case <-ctx.Done():
					return workspace.FinalizeInspection{}, ctx.Err()
				}
				return workspace.FinalizeInspection{}, errors.New("finalize exploded")
			},
		})
		tk := mustCreate(t, e, CreateRequest{Prompt: "first"})
		waitHandle(t, e, tk.ID, 2*time.Second)
		if _, err := e.CompleteWorkspace(ctx, WorkspaceIntentRequest{TaskID: tk.ID, ExecutionID: waitActiveRun(t, e, tk.ID)}); err != nil {
			t.Fatal(err)
		}
		mustFollowUpWith(t, e, tk.ID, FollowUpRequest{Prompt: "go on", Interrupt: true})
		close(firstRelease)
		close(firstResult)
		<-started
		mustFollowUp(t, e, tk.ID, "sent during finalization")
		close(release)
		waitStatus(t, e, tk.ID, StatusFailed, 3*time.Second)
		if reportsNaming(t, st, tk.ID, 0, "queued prompt(s) not delivered: workspace finalization failed") != 1 {
			t.Fatal("missing finalization failure report")
		}
	})
}

func TestEnsureWorkspaceAndEventType(t *testing.T) {
	ctx := context.Background()
	for _, detached := range []bool{false, true} {
		t.Run(map[bool]string{false: "creates provisioning", true: "rejects detached head"}[detached], func(t *testing.T) {
			s := openTestStore(t)
			eng := NewEngine(s, nil, NewBus(), 1)
			eng.SetWorkspaceRuntime(&fakeWorkspaceRuntime{detached: detached})
			id := "01ENSURE00000000000000000" + map[bool]string{false: "1", true: "2"}[detached]
			insertTask(t, s, store.Task{ID: id, Cwd: "/repo", Status: StatusRunning, WorkspacePolicy: "auto", WorkspaceSourceRoot: "/repo", WorkspaceScope: "."})
			ws, err := eng.ensureWorkspace(ctx, WorkspaceIntentRequest{TaskID: id, ExecutionID: "exec-1"})
			if detached {
				if err == nil || !strings.Contains(err.Error(), "detached HEAD") {
					t.Fatalf("err=%v", err)
				}
				if wss, _ := s.ListTaskWorkspaces(ctx, id); len(wss) != 0 {
					t.Fatalf("created workspaces=%d", len(wss))
				}
				return
			}
			if err != nil || ws.ID == "" || ws.State != store.WorkspaceProvisioning {
				t.Fatalf("ws=%+v err=%v", ws, err)
			}
		})
	}
	if !CheckWorkspaceEventType(store.Event{Type: "workspace_active"}, "workspace_active") ||
		CheckWorkspaceEventType(store.Event{Type: "workspace_active"}, "workspace_ready") {
		t.Fatal("CheckWorkspaceEventType mismatch")
	}
}

func TestFinalizeAndReconcileWorkspaces(t *testing.T) {
	ctx := context.Background()
	t.Run("finalize uses generation metadata and publishes events", func(t *testing.T) {
		s := openTestStore(t)
		rt := &fakeWorkspaceRuntime{}
		bus := NewBus()
		eng := NewEngine(s, nil, bus, 1)
		eng.SetWorkspaceRuntime(rt)
		const id = "01FINALTGT0000000000000001"
		insertTask(t, s, store.Task{
			ID: id, Cwd: "/legacy", Status: StatusRunning, WorkspaceMode: "worktree",
			WorkspaceSourceRoot: "/legacy", WorkspaceRoot: "/legacy/root", ExecutionCwd: "/legacy/cwd",
			WorkspaceScope: "wrong", WorkspaceBranch: "legacy-branch",
		})
		ws := store.WorkspaceGeneration{
			ID: id + ":g1", TaskID: id, Generation: 1, State: store.WorkspaceFinalizing,
			SourceRoot: "/source", Scope: "scope", TargetBranch: "develop", WorkspaceBranch: "kin/task/g1",
			PhysicalRoot: "/worktree", ExecutionCwd: "/worktree/scope", BaseOID: "base", CompletedExecutionID: "exec-1", CreatedAt: 1000, UpdatedAt: 1000,
		}
		insertWorkspaceGen(t, s, ws, true)

		sub := bus.Subscribe()
		defer bus.Unsubscribe(sub)
		if status, err := eng.finalizeWorkspace(ctx, id); err != nil || status != StatusSucceeded {
			t.Fatalf("status=%q err=%v", status, err)
		}
		rt.mu.Lock()
		gotTarget, gotMeta, gotRel := rt.fastForwardTargetBranch, rt.fastForwardMeta, rt.releaseMeta
		rt.mu.Unlock()
		if gotTarget != ws.TargetBranch || gotMeta.Root != ws.PhysicalRoot || gotMeta.Branch != ws.WorkspaceBranch || gotRel.Root != ws.PhysicalRoot {
			t.Fatalf("target=%q ff=%+v rel=%+v", gotTarget, gotMeta, gotRel)
		}
		want := map[string]bool{"workspace_finalizing": false, "workspace_integrated": false, "workspace_released": false}
		deadline := time.After(time.Second)
		for !(want["workspace_finalizing"] && want["workspace_integrated"] && want["workspace_released"]) {
			select {
			case msg := <-sub:
				if msg.Kind == "event" {
					if _, ok := want[msg.Data.(store.Event).Type]; ok {
						want[msg.Data.(store.Event).Type] = true
					}
				}
			case <-deadline:
				t.Fatalf("events=%+v", want)
			}
		}
	})

	t.Run("finalize retains integrated state when release fails", func(t *testing.T) {
		s := openTestStore(t)
		eng := NewEngine(s, nil, NewBus(), 1)
		eng.SetWorkspaceRuntime(&fakeWorkspaceRuntime{releaseErr: errors.New("remove failed")})
		const id = "01RELFAIL00000000000000001"
		insertTask(t, s, store.Task{ID: id, Cwd: "/source", Status: StatusRunning})
		insertWorkspaceGen(t, s, store.WorkspaceGeneration{
			ID: id + ":g1", TaskID: id, Generation: 1, State: store.WorkspaceFinalizing,
			SourceRoot: "/source", Scope: ".", TargetBranch: "main", WorkspaceBranch: "kin/task/g1",
			PhysicalRoot: "/worktree", ExecutionCwd: "/worktree", BaseOID: "base", CreatedAt: 1000, UpdatedAt: 1000,
		}, true)
		if _, err := eng.finalizeWorkspace(ctx, id); err == nil {
			t.Fatal("expected release failure")
		}
		if got, _ := s.GetCurrentWorkspace(ctx, id); got.State != store.WorkspaceIntegrated || got.ReleasedAt != nil {
			t.Fatalf("workspace=%+v", got)
		}
	})

	for _, tc := range []struct {
		name, taskStatus, target, wantStatus string
		state                                store.WorkspaceState
		ancestor, wantReleased               bool
		inspect                              *workspace.FinalizeInspection
	}{
		{"finalizing already fast-forwarded", StatusFailed, "final-head", StatusSucceeded, store.WorkspaceFinalizing, false, false, &workspace.FinalizeInspection{HeadOID: "final-head", TreeOID: "final-tree"}},
		{"finalizing integrated descendant", StatusFailed, "descendant-head", StatusSucceeded, store.WorkspaceFinalizing, true, false, &workspace.FinalizeInspection{HeadOID: "final-head", TreeOID: "final-tree"}},
		{"integrated uses generation metadata", StatusSucceeded, "", StatusSucceeded, store.WorkspaceIntegrated, false, true, nil},
	} {
		t.Run("reconcile "+tc.name, func(t *testing.T) {
			s := openTestStore(t)
			rt := &fakeWorkspaceRuntime{finalizeInspection: tc.inspect, integrationTarget: tc.target, ancestorResult: tc.ancestor}
			eng := NewEngine(s, nil, NewBus(), 1)
			eng.SetWorkspaceRuntime(rt)
			const id = "01RECONCILE000000000000001"
			insertTask(t, s, store.Task{ID: id, Cwd: "/legacy", Status: tc.taskStatus, WorkspaceMode: "worktree", WorkspaceRoot: "/legacy/root"})
			ws := store.WorkspaceGeneration{
				ID: id + ":g1", TaskID: id, Generation: 1, State: tc.state,
				SourceRoot: "/source", Scope: "scope", TargetBranch: "main", WorkspaceBranch: "kin/task/g1",
				PhysicalRoot: "/generation/root", ExecutionCwd: "/generation/root/scope", BaseOID: "base",
				ReviewBaseOID: "review-base", FinalHeadOID: "final-head", FinalTreeOID: "final-tree",
				CompletedExecutionID: "exec-1", CreatedAt: 1000, UpdatedAt: 1000,
			}
			insertWorkspaceGen(t, s, ws, true)
			if err := eng.reconcileWorkspaces(ctx); err != nil {
				t.Fatal(err)
			}
			if gotTask, _ := s.GetTask(ctx, id); gotTask.Status != tc.wantStatus {
				t.Fatalf("status=%q want %q", gotTask.Status, tc.wantStatus)
			}
			if tc.wantReleased {
				rt.mu.Lock()
				rel := rt.releaseMeta
				rt.mu.Unlock()
				if rt.getFFCalls() != 0 || rel.Root != ws.PhysicalRoot || rel.Cwd != ws.ExecutionCwd || rel.Branch != ws.WorkspaceBranch {
					t.Fatalf("ff=%d release=%+v", rt.getFFCalls(), rel)
				}
				if _, err := s.GetCurrentWorkspace(ctx, id); !errors.Is(err, store.ErrNotFound) {
					t.Fatalf("current=%v", err)
				}
				return
			}
			if gotWS, _ := s.GetWorkspace(ctx, ws.ID); rt.getFFCalls() != 0 || gotWS.State != store.WorkspaceReleased || gotWS.ReviewBaseOID != ws.ReviewBaseOID {
				t.Fatalf("ff=%d ws=%+v", rt.getFFCalls(), gotWS)
			}
		})
	}
}
