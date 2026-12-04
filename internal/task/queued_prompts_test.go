package task

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func runningTaskWithPendingApproval(t *testing.T, e *Engine) store.Task {
	t.Helper()
	tk := mustCreate(t, e, CreateRequest{Prompt: "start"})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
	if _, err := e.RequestApproval(context.Background(), CreateApprovalRequest{
		TaskID: tk.ID, Kind: "tool_use",
		Payload: json.RawMessage(`{"tool_name":"Write","input":{"file_path":"/tmp/x","content":"hi"}}`),
	}); err != nil {
		t.Fatal(err)
	}
	return waitStatus(t, e, tk.ID, StatusWaitingApproval, 2*time.Second)
}

func appendUserAndQueue(t *testing.T, st *store.Store, taskID, text string) store.Event {
	t.Helper()
	ctx := context.Background()
	ev, err := st.AppendEvent(ctx, taskID, "message", mustJSON(map[string]any{
		"role": "user", "content": []map[string]string{{"type": "text", "text": text}},
		"partial": false, "agent": "user", "speaker": "user", "source": "follow_up",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.AppendPendingPrompt(ctx, store.PendingPrompt{TaskID: taskID, Prompt: text, UserSeq: ev.Seq}); err != nil {
		t.Fatal(err)
	}
	return ev
}

func assertBroadcastErrorContains(t *testing.T, ch chan WSMessage, needle string) {
	t.Helper()
	deadline := time.After(2 * time.Second)
	for {
		select {
		case msg := <-ch:
			if ev, ok := msg.Data.(store.Event); ok && ev.Type == "error" && strings.Contains(string(ev.Payload), needle) {
				return
			}
		case <-deadline:
			t.Fatalf("error event %q not broadcast on bus", needle)
		}
	}
}

func TestAPromptSentToABusyTaskLeavesTheWorkAlone(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 4, longRunningAdapter())
	tk := runningTaskWithPendingApproval(t, e)
	q, err := e.RequestUserQuestion(ctx, CreateUserQuestionRequest{
		TaskID: tk.ID, Question: "Still?", Options: []UserQuestionOption{{Label: "A"}, {Label: "B"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	before, _ := st.GetTask(ctx, tk.ID)
	mustFollowUp(t, e, tk.ID, "also check the logs")
	if pending, _ := st.ListPendingForTask(ctx, tk.ID); len(pending) != 1 || pending[0].Decision != store.DecisionPending {
		t.Fatalf("pending approvals=%+v", pending)
	}
	if qs, _ := st.ListPendingUserQuestionsForTask(ctx, tk.ID); len(qs) != 1 || qs[0].ID != q.ID {
		t.Fatalf("pending questions=%+v", qs)
	}
	if after, _ := st.GetTask(ctx, tk.ID); after.Status != before.Status {
		t.Fatalf("status=%s want %s", after.Status, before.Status)
	}
	if queued, err := st.ListPendingPrompts(ctx, tk.ID); err != nil || len(queued) != 1 || queued[0].Prompt != "also check the logs" || queued[0].UserSeq <= 0 {
		t.Fatalf("queue=%+v err=%v", queued, err)
	}
	if n := userEventsNaming(t, st, tk.ID, "also check the logs"); n != 1 {
		t.Fatalf("user events=%d want 1", n)
	}
}

func TestQueuedPromptsAreDeliveredOnePerTurnInOrder(t *testing.T) {
	ad := &fakeAdapter{events: liveRunEvents()[:1], runFor: 40 * time.Millisecond}
	e, st := testEngine(t, 4, ad)
	tk := mustCreate(t, e, CreateRequest{Prompt: "alpha"})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
	mustFollowUp(t, e, tk.ID, "beta")
	mustFollowUp(t, e, tk.ID, "gamma")
	specs := waitForStarts(t, ad, 3, 5*time.Second)
	for i, want := range []string{"alpha", "beta", "gamma"} {
		if !strings.Contains(specs[i].Prompt, want) {
			t.Fatalf("run %d prompt=%q want %q", i, specs[i].Prompt, want)
		}
	}
	if left, err := st.ListPendingPrompts(context.Background(), tk.ID); err != nil || len(left) != 0 {
		t.Fatalf("queue=%+v err=%v", left, err)
	}
}

func TestCancelDiscardsQueuedPromptsAndSaysSo(t *testing.T) {
	e, st := testEngine(t, 4, longRunningAdapter())
	tk := runningTaskWithPendingApproval(t, e)
	mustFollowUp(t, e, tk.ID, "never mind")
	live := e.bus.Subscribe()
	defer e.bus.Unsubscribe(live)
	mustCancel(t, e, tk.ID)
	if left, _ := st.ListPendingPrompts(context.Background(), tk.ID); len(left) != 0 {
		t.Fatalf("queue survived cancel: %+v", left)
	}
	if reportsNaming(t, st, tk.ID, 0, "queued prompt") == 0 {
		t.Fatal("discarded prompt not reported")
	}
	assertBroadcastErrorContains(t, live, "queued prompt")
}

func TestQueuedPromptOutlivesRestart(t *testing.T) {
	ctx := context.Background()
	for _, waitInput := range []bool{false, true} {
		name := "while running"
		if waitInput {
			name = "while waiting for input"
		}
		t.Run(name, func(t *testing.T) {
			st := openTestStore(t)
			e1 := NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": longRunningAdapter()}, NewBus(), 2)
			tk := mustCreate(t, e1, CreateRequest{Prompt: "start"})
			waitStatus(t, e1, tk.ID, StatusRunning, 2*time.Second)
			if waitInput {
				if _, err := e1.RequestUserQuestion(ctx, CreateUserQuestionRequest{
					TaskID: tk.ID, Question: "Which file?", Options: []UserQuestionOption{{Label: "A"}, {Label: "B"}},
				}); err != nil {
					t.Fatal(err)
				}
				waitStatus(t, e1, tk.ID, StatusWaitingInput, 2*time.Second)
			}
			const msg = "still there after a restart?"
			mustFollowUp(t, e1, tk.ID, msg)
			e1.Close()

			answering := &fakeAdapter{events: liveRunEvents()[:1], runFor: 10 * time.Millisecond}
			e2 := NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": answering}, NewBus(), 2)
			t.Cleanup(e2.Close)
			if err := e2.Recover(ctx); err != nil {
				t.Fatal(err)
			}
			specs := waitForStarts(t, answering, 1, 5*time.Second)
			if !strings.Contains(specs[0].Prompt, msg) {
				t.Fatalf("recovered prompt=%q want %q", specs[0].Prompt, msg)
			}
			if left, err := st.ListPendingPrompts(ctx, tk.ID); err != nil || len(left) != 0 {
				t.Fatalf("queue=%+v err=%v", left, err)
			}
		})
	}
}

func TestFailedQueueDeliveryIsReported(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name, dropTable, followUpAgent, prompt, wantNeedle string
	}{
		{"unreadable queue", "task_pending_prompts", "", "answer this", "could not be delivered"},
		{"session error names message", "task_agent_sessions", "kin", "send it to the other one", "send it to the other one"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ad := &fakeAdapter{events: []adapter.Event{{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1"}`)}}, runFor: 250 * time.Millisecond}
			e, st := testEngineWithAdapters(t, 4, map[string]adapter.Adapter{"claude-code": ad, "kin": ad})
			tk := mustCreate(t, e, CreateRequest{Prompt: "start"})
			waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
			mustFollowUpWith(t, e, tk.ID, FollowUpRequest{Prompt: tc.prompt, Agent: tc.followUpAgent})
			if _, err := st.DB().ExecContext(ctx, `DROP TABLE `+tc.dropTable); err != nil {
				t.Fatal(err)
			}
			waitCond(t, 5*time.Second, "failed delivery not reported", func() bool {
				return reportsNaming(t, st, tk.ID, 0, "could not be delivered") > 0 &&
					reportsNaming(t, st, tk.ID, 0, tc.wantNeedle) > 0
			})
		})
	}
}

func TestAQueuedMessageIsNamedInOneLine(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"  and the docs too\n", `"and the docs too"`},
		{"line one\nline two", `"line one line two"`},
		{strings.Repeat("x", 60), `"` + strings.Repeat("x", 48) + `…"`},
		{"   ", "no text"},
	} {
		if got := messageLabel(tc.in); (tc.want == "no text" && !strings.Contains(got, tc.want)) || (tc.want != "no text" && got != tc.want) {
			t.Fatalf("messageLabel(%q)=%s want %s", tc.in, got, tc.want)
		}
	}
}

func TestAWorkspaceFailureReportsThePromptsItCouldNotDeliver(t *testing.T) {
	ctx := context.Background()
	ad := &fakeAdapter{events: []adapter.Event{{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1"}`)}}, runFor: 250 * time.Millisecond}
	e, st := testEngine(t, 4, ad)
	e.SetWorkspaceRuntime(&fakeWorkspaceRuntime{failInspectFinalizable: errors.New("worktree is dirty")})
	tk := mustCreate(t, e, CreateRequest{Prompt: "start", WorkspaceMode: workspace.ModeWorktree})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
	mustFollowUp(t, e, tk.ID, "also update the changelog")
	ws, err := st.GetCurrentWorkspace(ctx, tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.CompleteWorkspace(ctx, WorkspaceIntentRequest{TaskID: tk.ID, ExecutionID: ws.RequestedExecutionID}); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, e, tk.ID, StatusFailed, 5*time.Second)
	waitCond(t, 2*time.Second, "stranded queue not reported", func() bool {
		return reportsNaming(t, st, tk.ID, 0, "not delivered") > 0
	})
	if left, err := st.ListPendingPrompts(ctx, tk.ID); err != nil || len(left) != 1 {
		t.Fatalf("queue=%+v err=%v", left, err)
	}
}

func TestRetryAndRestartQueueRecovery(t *testing.T) {
	ctx := context.Background()
	t.Run("retry drops queued prompts whose message it deleted", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		tk := mustCreate(t, e, CreateRequest{Prompt: "first turn"})
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		appendUserAndQueue(t, st, tk.ID, "never answered")
		live := e.bus.Subscribe()
		defer e.bus.Unsubscribe(live)
		if _, err := e.Retry(ctx, tk.ID, RetryRequest{FromSeq: firstUserSeq(t, st, tk.ID)}); err != nil {
			t.Fatal(err)
		}
		if left, _ := st.ListPendingPrompts(ctx, tk.ID); len(left) != 0 {
			t.Fatalf("queue=%+v", left)
		}
		if reportsNaming(t, st, tk.ID, 0, "queued prompt(s) discarded") == 0 {
			t.Fatal("discard report missing")
		}
		assertBroadcastErrorContains(t, live, "queued prompt(s) discarded")
	})

	for _, deliverBoth := range []bool{false, true} {
		name := "retry discard report survives crash before publish"
		if deliverBoth {
			name = "restart queues task once when both recoveries want it"
		}
		t.Run(name, func(t *testing.T) {
			st := openTestStore(t)
			id := "01RETRYQRECOVERY000000000" + map[bool]string{false: "1", true: "2"}[deliverBoth]
			insertTask(t, st, store.Task{ID: id, Title: "retry", Agent: "kin", Cwd: t.TempDir(), Prompt: "first turn", Status: StatusFailed})
			first, err := st.AppendEvent(ctx, id, "message", json.RawMessage(`{"role":"user","content":[{"type":"text","text":"first turn"}],"speaker":"user"}`))
			if err != nil {
				t.Fatal(err)
			}
			queued := appendUserAndQueue(t, st, id, "never answered")
			fromSeq := first.Seq
			if deliverBoth {
				fromSeq = queued.Seq + 1
			}
			if err := st.BeginRetryRestore(ctx, store.RetryRestoreIntent{
				TaskID: id, FromSeq: fromSeq, Prompt: "after",
				UserPayload: json.RawMessage(`{"role":"user","content":[{"type":"text","text":"after"}]}`),
			}); err != nil {
				t.Fatal(err)
			}
			if _, err := st.CompleteRetryRestore(ctx, id); err != nil {
				t.Fatal(err)
			}

			ad := &fakeAdapter{events: successEvents()}
			if deliverBoth {
				ad.gate = make(chan struct{})
			}
			e := NewEngineFromAdapters(st, map[string]adapter.Adapter{"kin": ad}, NewBus(), 1)
			t.Cleanup(e.Close)
			if err := e.Recover(ctx); err != nil {
				t.Fatal(err)
			}
			if !deliverBoth {
				waitStatus(t, e, id, StatusSucceeded, 3*time.Second)
				if reportsNaming(t, st, id, 0, "queued prompt(s) discarded") == 0 {
					t.Fatal("discard report lost across restart")
				}
				return
			}
			e.mu.Lock()
			var copies int
			for _, qid := range e.queue {
				if qid == id {
					copies++
				}
			}
			e.mu.Unlock()
			if copies != 0 {
				t.Fatalf("start queue copies=%d want 0", copies)
			}
			close(ad.gate)
			waitStatus(t, e, id, StatusSucceeded, 5*time.Second)
			specs := waitForStarts(t, ad, 1, 5*time.Second)
			if len(specs) != 1 || !strings.Contains(specs[0].Prompt, "never answered") {
				t.Fatalf("specs=%+v", specs)
			}
			if left, _ := st.ListPendingPrompts(ctx, id); len(left) != 0 {
				t.Fatalf("queue=%+v", left)
			}
		})
	}
}

func TestDeliveredAndInterruptAnchors(t *testing.T) {
	ctx := context.Background()
	t.Run("delivered prompt answered once and anchored at own message", func(t *testing.T) {
		gate := make(chan struct{})
		release := releaseOnce(gate)
		defer release()
		firstStart := make(chan struct{}, 1)
		var once sync.Once
		ad := &fakeAdapter{
			events:  []adapter.Event{{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1"}`)}},
			runFor:  40 * time.Millisecond,
			gate:    gate,
			onStart: func(adapter.TaskSpec) { once.Do(func() { firstStart <- struct{}{} }) },
		}
		e, st := testEngine(t, 4, ad)
		rt := &fakeWorkspaceRuntime{}
		e.SetWorkspaceRuntime(rt)
		tk := mustCreate(t, e, CreateRequest{Prompt: "alpha", WorkspaceMode: workspace.ModeWorktree})
		select {
		case <-firstStart:
		case <-time.After(2 * time.Second):
			t.Fatal("first turn did not start")
		}
		mustFollowUp(t, e, tk.ID, "beta")
		queued, _ := st.ListPendingPrompts(ctx, tk.ID)
		if len(queued) != 1 {
			t.Fatalf("queue=%+v", queued)
		}
		release()
		specs := waitForStarts(t, ad, 2, 5*time.Second)
		if specs[1].SessionRef == "" || strings.Contains(specs[1].Prompt, "interrupted") || !strings.Contains(specs[1].Prompt, "beta") {
			t.Fatalf("delivered spec=%+v", specs[1])
		}
		if n := userEventsNaming(t, st, tk.ID, "beta"); n != 1 {
			t.Fatalf("user copies=%d want 1", n)
		}
		var anchored bool
		for _, c := range rt.getCaptures() {
			anchored = anchored || c.EventSeq == queued[0].UserSeq
		}
		if !anchored {
			t.Fatalf("no capture at seq %d", queued[0].UserSeq)
		}
	})

	t.Run("interrupt anchored at own message not newer queued one", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		rt := &fakeWorkspaceRuntime{}
		e.SetWorkspaceRuntime(rt)
		tk := mustCreate(t, e, CreateRequest{Prompt: "the one being interrupted", WorkspaceMode: workspace.ModeWorktree})
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		ownSeq := firstUserSeq(t, st, tk.ID)
		newer := appendUserAndQueue(t, st, tk.ID, "sent while winding down")
		if _, err := e.applyPendingFollowUp(ctx, tk.ID, pendingFollowUp{
			req: FollowUpRequest{Prompt: "stop and do this instead"}, fromAgent: "claude-code", interrupted: true, userSeq: ownSeq,
		}); err != nil {
			t.Fatal(err)
		}
		var atOwn, atNewer bool
		for _, c := range rt.getCaptures() {
			atOwn = atOwn || c.EventSeq == ownSeq
			atNewer = atNewer || c.EventSeq == newer.Seq
		}
		if !atOwn || atNewer {
			t.Fatalf("atOwn=%v atNewer=%v captures=%+v", atOwn, atNewer, rt.getCaptures())
		}
	})

	t.Run("orchestrated turn end delivers queued message", func(t *testing.T) {
		ad := &fakeAdapter{gate: make(chan struct{}), events: successEvents()}
		e, _ := testEngine(t, 4, ad)
		tk := mustCreate(t, e, CreateRequest{Prompt: "start"})
		waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
		mustFollowUp(t, e, tk.ID, "also check the logs")
		e.finishOrchestrated(ctx, tk.ID, waitActiveRun(t, e, tk.ID), false)
		specs := waitForStarts(t, ad, 2, 5*time.Second)
		if !strings.Contains(specs[1].Prompt, "also check the logs") {
			t.Fatalf("spec=%+v", specs[1])
		}
		close(ad.gate)
		waitStatus(t, e, tk.ID, StatusSucceeded, 5*time.Second)
	})

	t.Run("interrupt over delivered message reports older replaced", func(t *testing.T) {
		e, st := testEngine(t, 1, &fakeAdapter{events: liveRunEvents(), runFor: 30 * time.Second})
		holder := mustCreate(t, e, CreateRequest{Prompt: "hold"})
		waitHandle(t, e, holder.ID, 2*time.Second)
		tk := mustCreate(t, e, CreateRequest{Prompt: "first"})
		waitStatus(t, e, tk.ID, StatusQueued, 2*time.Second)
		const older = "also check the logs"
		mustFollowUp(t, e, tk.ID, older)
		if _, ok, err := e.deliverQueuedPrompt(ctx, tk.ID); err != nil || !ok {
			t.Fatalf("deliver=(%v, %v)", ok, err)
		}
		mustFollowUpWith(t, e, tk.ID, FollowUpRequest{Prompt: "stop and do Y", Interrupt: true})
		if reportsNaming(t, st, tk.ID, 0, older) != 1 || reportsNaming(t, st, tk.ID, 0, "stop and do Y") != 0 || userEventsNaming(t, st, tk.ID, older) != 1 {
			t.Fatal("unexpected reports/user copies")
		}
	})

	t.Run("cancel reports parked interrupt dropped", func(t *testing.T) {
		firstRelease, firstResult := make(chan struct{}), make(chan struct{})
		e, st := testEngine(t, 4, overlappingRunAdapter(firstRelease, firstResult, make(chan struct{})))
		tk := mustCreate(t, e, CreateRequest{Prompt: "start"})
		waitHandle(t, e, tk.ID, 2*time.Second)
		close(firstRelease)
		mustFollowUpWith(t, e, tk.ID, FollowUpRequest{Prompt: "and the tests too", Interrupt: true})
		e.mu.Lock()
		_, parked := e.pendingFollowUp[tk.ID]
		e.mu.Unlock()
		if !parked {
			t.Fatal("interrupt did not park")
		}
		mustCancel(t, e, tk.ID)
		waitStatus(t, e, tk.ID, StatusCanceled, 2*time.Second)
		if reportsNaming(t, st, tk.ID, 0, `"and the tests too"`) == 0 {
			t.Fatal("canceled parked interrupt not reported")
		}
	})
}

func TestCancelPreventsQueuedOrInterruptRevival(t *testing.T) {
	ctx := context.Background()
	t.Run("queued delivery refuses canceled task while user follow-up revives", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents(), runFor: 30 * time.Second})
		tk := mustCreate(t, e, CreateRequest{Prompt: "start"})
		waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
		execID := waitActiveRun(t, e, tk.ID)
		mustCancel(t, e, tk.ID)
		waitStatus(t, e, tk.ID, StatusCanceled, 2*time.Second)

		ev := appendUserAndQueue(t, st, tk.ID, "one more thing")
		_, ok, err := e.deliverQueuedPrompt(ctx, tk.ID)
		if !ok || !errors.Is(err, store.ErrTaskCanceled) {
			t.Fatalf("deliver=(%v, %v)", ok, err)
		}
		if got, _ := e.Get(ctx, tk.ID); got.Status != StatusCanceled {
			t.Fatalf("status=%s", got.Status)
		}
		if _, gated := e.persistRunEvent(ctx, tk.ID, execID, "error", mustJSON(map[string]string{"message": err.Error()})); !errors.Is(gated, store.ErrConflict) {
			t.Fatalf("run-scoped error=%v want ErrConflict", gated)
		}
		e.reportUndelivered(ctx, tk.ID, err)
		if reportsNaming(t, st, tk.ID, ev.Seq, `"one more thing"`) != 1 {
			t.Fatal("undelivered report missing")
		}

		appendUserAndQueue(t, st, tk.ID, "actually, keep going")
		revived, ok, err := e.deliverQueuedPromptReviving(ctx, tk.ID)
		if err != nil || !ok || revived.Status == StatusCanceled {
			t.Fatalf("revive=(%+v, %v, %v)", revived, ok, err)
		}
	})

	for _, tc := range []struct {
		name      string
		deferred  bool
		queuedHit bool
		prompt    string
	}{
		{"deferred interrupt cannot revive canceled task", true, false, "and the tests too"},
		{"interrupt cannot revive canceled running task", false, false, "and the tests too"},
		{"interrupt cannot revive queued task canceled behind it", false, true, "answer this instead"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, st := testEngine(t, 1, longRunningAdapter())
			target := mustCreate(t, e, CreateRequest{Prompt: "start"})
			waitStatus(t, e, target.ID, StatusRunning, 2*time.Second)
			if tc.queuedHit {
				target = mustCreate(t, e, CreateRequest{Prompt: "second"})
				waitStatus(t, e, target.ID, StatusQueued, 2*time.Second)
				canceled := StatusCanceled
				_ = st.UpdateTask(ctx, target.ID, store.TaskPatch{Status: &canceled})
			} else {
				mustCancel(t, e, target.ID)
				waitStatus(t, e, target.ID, StatusCanceled, 2*time.Second)
			}
			var err error
			if tc.deferred {
				_, err = e.applyPendingFollowUp(ctx, target.ID, pendingFollowUp{req: FollowUpRequest{Prompt: tc.prompt}, fromAgent: "claude-code", interrupted: true})
			} else {
				_, err = e.interruptAndFollowUp(ctx, target.ID, target, FollowUpRequest{Prompt: tc.prompt})
			}
			if !errors.Is(err, store.ErrTaskCanceled) || !strings.Contains(err.Error(), `"`+tc.prompt+`"`) {
				t.Fatalf("err=%v", err)
			}
			if got, _ := e.Get(ctx, target.ID); got.Status != StatusCanceled {
				t.Fatalf("status=%s", got.Status)
			}
			if !tc.deferred && reportsNaming(t, st, target.ID, 0, `"`+tc.prompt+`"`) == 0 {
				t.Fatal("missing undelivered report")
			}
			if tc.queuedHit {
				e.mu.Lock()
				for _, qid := range e.queue {
					if qid == target.ID {
						e.mu.Unlock()
						t.Fatal("canceled task remained in start queue")
					}
				}
				e.mu.Unlock()
				if userEventsNaming(t, st, target.ID, tc.prompt) != 1 {
					t.Fatal("unexpected user event count")
				}
			}
		})
	}
}
