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

type terminalPush struct {
	status  string
	reports []string
}

type reportWatchingNotifier struct {
	store *store.Store
	seen  chan terminalPush
}

func (n *reportWatchingNotifier) NotifyApproval(context.Context, string, string, string) {}

func (n *reportWatchingNotifier) NotifyTaskTerminal(ctx context.Context, id, _, status string) {
	var reports []string
	if events, err := n.store.ListEvents(ctx, id, 0); err == nil {
		for _, ev := range events {
			var payload map[string]any
			if ev.Type == "error" && json.Unmarshal(ev.Payload, &payload) == nil {
				if msg, _ := payload["message"].(string); strings.Contains(msg, "not delivered") {
					reports = append(reports, msg)
				}
			}
		}
	}
	select {
	case n.seen <- terminalPush{status: status, reports: reports}:
	default:
	}
}

func startFinalizingWorktreeTask(t *testing.T, workers int, rt *fakeWorkspaceRuntime, cancelRun bool) (*Engine, *store.Store, *fakeAdapter, store.Task, string) {
	t.Helper()
	ad := &fakeAdapter{gate: make(chan struct{}), events: successEvents()}
	e, st := testEngine(t, workers, ad)
	e.SetWorkspaceRuntime(rt)
	tk := mustCreate(t, e, CreateRequest{Prompt: "start", WorkspaceMode: workspace.ModeWorktree})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
	execID := waitActiveRun(t, e, tk.ID)
	if cancelRun {
		e.mu.Lock()
		e.canceled[tk.ID] = true
		e.mu.Unlock()
	}
	return e, st, ad, tk, execID
}

func TestTerminalNotificationAndExactlyOnceReport(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name       string
		cancelRun  bool
		wantStatus string
		wantReport string
	}{
		{"workspace failure", false, StatusFailed, "1 queued prompt(s) not delivered: workspace finalization failed"},
		{"canceled turn", true, StatusCanceled, "1 queued prompt(s) not delivered: the task was canceled"},
	} {
		t.Run(tc.name+" notification sees report", func(t *testing.T) {
			rt := &fakeWorkspaceRuntime{failInspectFinalizable: errors.New("worktree is dirty")}
			var releaseFinalize func()
			if tc.cancelRun {
				rt = &fakeWorkspaceRuntime{finalizeStarted: make(chan struct{}), finalizeRelease: make(chan struct{})}
				releaseFinalize = releaseOnce(rt.finalizeRelease)
				t.Cleanup(releaseFinalize)
			}
			e, st, ad, tk, execID := startFinalizingWorktreeTask(t, 4, rt, tc.cancelRun)
			n := &reportWatchingNotifier{store: st, seen: make(chan terminalPush, 4)}
			e.SetNotifier(n)
			if !tc.cancelRun {
				mustFollowUp(t, e, tk.ID, "also update the changelog")
			}
			if _, err := e.CompleteWorkspace(ctx, WorkspaceIntentRequest{TaskID: tk.ID, ExecutionID: execID}); err != nil {
				t.Fatal(err)
			}
			close(ad.gate)
			if tc.cancelRun {
				<-rt.finalizeStarted
				mustFollowUp(t, e, tk.ID, "sent during finalization")
				releaseFinalize()
			}
			select {
			case push := <-n.seen:
				if push.status != tc.wantStatus || len(push.reports) != 1 || push.reports[0] != tc.wantReport {
					t.Fatalf("push=%+v want status=%s report=%q", push, tc.wantStatus, tc.wantReport)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("timed out waiting for terminal notification")
			}
			waitStatus(t, e, tk.ID, tc.wantStatus, 5*time.Second)
		})

		t.Run(tc.name+" reports queued prompts once", func(t *testing.T) {
			rt := &fakeWorkspaceRuntime{}
			if !tc.cancelRun {
				rt.failInspectFinalizable = errors.New("worktree is dirty")
			}
			e, st, ad, tk, execID := startFinalizingWorktreeTask(t, 1, rt, tc.cancelRun)
			mustFollowUp(t, e, tk.ID, "also update the changelog")
			if _, err := e.CompleteWorkspace(ctx, WorkspaceIntentRequest{TaskID: tk.ID, ExecutionID: execID}); err != nil {
				t.Fatal(err)
			}
			mustCreate(t, e, CreateRequest{Prompt: "sentinel"})
			close(ad.gate)
			waitStatus(t, e, tk.ID, tc.wantStatus, 5*time.Second)
			waitForStarts(t, ad, 2, 5*time.Second)
			if n := reportsNaming(t, st, tk.ID, 0, tc.wantReport); n != 1 {
				t.Fatalf("reports=%d want 1", n)
			}
		})
	}
}

func TestTheTailSettleReportsOnlyMessagesAcceptedAfterTheTransition(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
	tk := finalizingTask(t, e, st, "01SETTLEWATERMARK00000001")
	mustFollowUp(t, e, tk.ID, "named by the transition")
	e.mu.Lock()
	e.activeRuns[tk.ID] = "execution-1"
	e.mu.Unlock()
	_, through, err := e.finishRunWithReport(ctx, tk.ID, "execution-1", StatusFailed, nil, nil, "workspace finalization failed")
	if err != nil || through == 0 {
		t.Fatalf("through=%d err=%v", through, err)
	}
	mustFollowUp(t, e, tk.ID, "accepted after the transition")
	queued, _ := st.ListPendingPrompts(ctx, tk.ID)
	if len(queued) != 2 {
		t.Fatalf("queue=%+v", queued)
	}
	if _, removed, err := st.WithdrawPendingPrompt(ctx, tk.ID, queued[0].ID); err != nil || !removed {
		t.Fatalf("withdraw=(%v, %v)", removed, err)
	}
	e.clearWorkspaceCompletion(tk.ID, "execution-1")
	e.settlePromptsQueuedDuringFinalization(ctx, tk.ID, "workspace finalization failed", through)
	if reportsNaming(t, st, tk.ID, 0, "not delivered") != 2 ||
		reportsNaming(t, st, tk.ID, 0, "1 queued prompt(s) not delivered: workspace finalization failed") != 2 {
		t.Fatal("expected two separate single-message reports")
	}
}

func startOrchestratedTurnFinalizing(t *testing.T, e *Engine, ctx context.Context, cancelFirst bool) (string, string, chan struct{}) {
	t.Helper()
	tk := mustCreate(t, e, CreateRequest{Prompt: "start"})
	waitStatus(t, e, tk.ID, StatusRunning, 5*time.Second)
	execID := waitActiveRun(t, e, tk.ID)
	if _, err := e.CompleteWorkspace(ctx, WorkspaceIntentRequest{TaskID: tk.ID, ExecutionID: execID}); err != nil {
		t.Fatal(err)
	}
	if cancelFirst {
		e.mu.Lock()
		e.canceled[tk.ID] = true
		e.mu.Unlock()
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		e.finishOrchestrated(ctx, tk.ID, execID, false)
	}()
	return tk.ID, execID, done
}

func TestOrchestratedFinalizationPromptLifecycle(t *testing.T) {
	ctx := context.Background()
	assertCommitState := func(t *testing.T, e *Engine, id, execID string) {
		t.Helper()
		e.mu.Lock()
		committing, settles := e.workspaceCommitting[id], e.workspaceCommitSettles[id]
		e.mu.Unlock()
		if committing != execID || !settles {
			t.Fatalf("committing=%q settles=%v", committing, settles)
		}
	}

	t.Run("queued during finalization is delivered", func(t *testing.T) {
		ad := &fakeAdapter{gate: make(chan struct{}), events: successEvents()}
		e, st := testEngine(t, 4, ad)
		rt := &fakeWorkspaceRuntime{finalizeStarted: make(chan struct{}), finalizeRelease: make(chan struct{})}
		e.SetWorkspaceRuntime(rt)
		releaseGate := releaseOnce(ad.gate)
		t.Cleanup(releaseGate)

		id, execID, done := startOrchestratedTurnFinalizing(t, e, ctx, false)
		<-rt.finalizeStarted
		mustFollowUp(t, e, id, "sent during finalization")
		if ad.startCount() != 1 {
			t.Fatalf("starts=%d want 1", ad.startCount())
		}
		assertCommitState(t, e, id, execID)
		close(rt.finalizeRelease)
		specs := waitForStarts(t, ad, 2, 5*time.Second)
		if !strings.Contains(specs[1].Prompt, "sent during finalization") {
			t.Fatalf("spec=%+v", specs[1])
		}
		releaseGate()
		<-done
		waitStatus(t, e, id, StatusSucceeded, 5*time.Second)
		if left, _ := st.ListPendingPrompts(ctx, id); len(left) != 0 {
			t.Fatalf("queue=%+v", left)
		}
	})

	t.Run("accepted after drain is settled", func(t *testing.T) {
		ad := &fakeAdapter{gate: make(chan struct{}), events: successEvents()}
		e, st := testEngine(t, 4, ad)
		e.SetWorkspaceRuntime(&fakeWorkspaceRuntime{})
		notifier := newParkedNotifier()
		e.SetNotifier(notifier)
		t.Cleanup(notifier.releaseAll)
		releaseGate := releaseOnce(ad.gate)
		t.Cleanup(releaseGate)

		id, execID, done := startOrchestratedTurnFinalizing(t, e, ctx, false)
		<-notifier.reached
		if got, _ := e.Get(ctx, id); got.Status != StatusSucceeded {
			t.Fatalf("status=%s", got.Status)
		}
		assertCommitState(t, e, id, execID)
		mustFollowUp(t, e, id, "after the drain")
		if ad.startCount() != 1 {
			t.Fatalf("starts=%d want 1", ad.startCount())
		}
		notifier.releaseAll()
		<-done
		specs := waitForStarts(t, ad, 2, 5*time.Second)
		if !strings.Contains(specs[1].Prompt, "after the drain") {
			t.Fatalf("spec=%+v", specs[1])
		}
		releaseGate()
		waitStatus(t, e, id, StatusSucceeded, 5*time.Second)
		if left, _ := st.ListPendingPrompts(ctx, id); len(left) != 0 {
			t.Fatalf("queue=%+v", left)
		}
	})

	for _, tc := range []struct {
		name, wantStatus, needle string
		cancelTurn               bool
	}{
		{"failure reports queued prompts", StatusFailed, "queued prompt(s) not delivered: workspace finalization failed", false},
		{"cancel reports queued prompts", StatusCanceled, "queued prompt(s) not delivered: the task was canceled", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ad := &fakeAdapter{gate: make(chan struct{}), events: successEvents()}
			e, st := testEngine(t, 4, ad)
			started, release := make(chan struct{}), make(chan struct{})
			rt := &fakeWorkspaceRuntime{finalizeStarted: started, finalizeRelease: release}
			if !tc.cancelTurn {
				rt = &fakeWorkspaceRuntime{inspectFinalizableFn: func(ctx context.Context, _ workspace.Metadata) (workspace.FinalizeInspection, error) {
					close(started)
					select {
					case <-release:
					case <-ctx.Done():
						return workspace.FinalizeInspection{}, ctx.Err()
					}
					return workspace.FinalizeInspection{}, errors.New("finalize exploded")
				}}
			}
			e.SetWorkspaceRuntime(rt)
			t.Cleanup(func() { close(ad.gate) })

			id, _, done := startOrchestratedTurnFinalizing(t, e, ctx, tc.cancelTurn)
			<-started
			mustFollowUp(t, e, id, "sent during finalization")
			close(release)
			waitStatus(t, e, id, tc.wantStatus, 5*time.Second)
			<-done
			waitCond(t, 3*time.Second, "missing report", func() bool {
				return reportsNaming(t, st, id, 0, tc.needle) == 1
			})
			if q, _ := st.ListPendingPrompts(ctx, id); len(q) != 1 || q[0].Prompt != "sent during finalization" {
				t.Fatalf("queue=%+v", q)
			}
			if tc.cancelTurn && ad.startCount() != 1 {
				t.Fatalf("starts=%d want 1", ad.startCount())
			}
		})
	}
}
