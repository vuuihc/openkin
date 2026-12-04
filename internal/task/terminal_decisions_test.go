package task

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
)

func startedTask(t *testing.T) (e *Engine, st *store.Store, taskID, executionID string) {
	t.Helper()
	e, st = testEngine(t, 4, longRunningAdapter())
	tk := mustCreate(t, e, CreateRequest{Prompt: "work"})
	waitStatus(t, e, tk.ID, StatusRunning, 5*time.Second)
	waitHandle(t, e, tk.ID, 5*time.Second)
	return e, st, tk.ID, waitActiveRun(t, e, tk.ID)
}

func requestPendingApproval(t *testing.T, e *Engine, taskID string) store.Approval {
	t.Helper()
	a, err := e.RequestApproval(context.Background(), CreateApprovalRequest{
		TaskID: taskID, Kind: "tool_use", Payload: json.RawMessage(`{"tool_name":"Write","input":{"file_path":"/tmp/x"}}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func requestPendingQuestion(t *testing.T, e *Engine, taskID string) store.UserQuestion {
	t.Helper()
	q, err := e.RequestUserQuestion(context.Background(), CreateUserQuestionRequest{
		TaskID: taskID, Question: "Which auth method?", Header: "Auth method",
		Options: []UserQuestionOption{{Label: "JWT"}, {Label: "Session"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return q
}

func wantNoPendingDecisions(t *testing.T, e *Engine, st *store.Store, taskID string) {
	t.Helper()
	ctx := context.Background()
	if pending, err := st.ListPendingForTask(ctx, taskID); err != nil || len(pending) != 0 {
		t.Fatalf("pending approvals=%+v err=%v", pending, err)
	}
	if pending, err := st.ListPendingUserQuestionsForTask(ctx, taskID); err != nil || len(pending) != 0 {
		t.Fatalf("pending questions=%+v err=%v", pending, err)
	}
	if approvals, err := e.ListApprovals(ctx, store.ListApprovalsOpts{Status: store.DecisionPending, Scope: store.Unscoped()}); err != nil {
		t.Fatal(err)
	} else {
		for _, a := range approvals {
			if a.TaskID == taskID {
				t.Fatalf("pending approval %s exposed for ended task", a.ID)
			}
		}
	}
	if questions, err := e.ListUserQuestions(ctx, store.ListUserQuestionsOpts{Status: store.UQStatusPending, Scope: store.Unscoped()}); err != nil {
		t.Fatal(err)
	} else {
		for _, q := range questions {
			if q.TaskID == taskID {
				t.Fatalf("pending question %s exposed for ended task", q.ID)
			}
		}
	}
}

func TestTerminalStateResolvesPendingDecisions(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name         string
		humanApprove bool
		end          func(e *Engine, taskID, execID string)
		wantApproval string
		wantQuestion string
	}{
		{
			name:         "finishRun failed expires approval",
			end:          func(e *Engine, id, execID string) { _, _ = e.finishRun(ctx, id, execID, StatusFailed, nil, nil) },
			wantApproval: store.DecisionExpired,
		},
		{
			name:         "finishRun succeeded answers question",
			end:          func(e *Engine, id, execID string) { _, _ = e.finishRun(ctx, id, execID, StatusSucceeded, nil, nil) },
			wantQuestion: store.UQStatusAnswered,
		},
		{
			name:         "finishOrchestrated settles both",
			end:          func(e *Engine, id, execID string) { e.finishOrchestrated(ctx, id, execID, false) },
			wantApproval: store.DecisionExpired,
			wantQuestion: store.UQStatusAnswered,
		},
		{
			name:         "cancel settles both",
			end:          func(e *Engine, id, _ string) { _, _ = e.Cancel(ctx, id) },
			wantApproval: store.DecisionDenied,
			wantQuestion: store.UQStatusAnswered,
		},
		{
			name:         "finish keeps human decision while settling pending",
			humanApprove: true,
			end:          func(e *Engine, id, execID string) { _, _ = e.finishRun(ctx, id, execID, StatusFailed, nil, nil) },
			wantApproval: store.DecisionExpired,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e, st, taskID, execID := startedTask(t)
			var humanID string
			if tc.humanApprove {
				human := requestPendingApproval(t, e, taskID)
				if _, err := e.Decide(ctx, human.ID, store.DecisionApproved, "web"); err != nil {
					t.Fatal(err)
				}
				humanID = human.ID
			}
			var aID, qID string
			if tc.wantApproval != "" {
				aID = requestPendingApproval(t, e, taskID).ID
			}
			if tc.wantQuestion != "" {
				qID = requestPendingQuestion(t, e, taskID).ID
			}

			tc.end(e, taskID, execID)
			if humanID != "" {
				if kept, _ := st.GetApproval(ctx, humanID); kept.Decision != store.DecisionApproved || kept.DecidedVia == nil || *kept.DecidedVia != "web" {
					t.Fatalf("human decision mutated: %+v", kept)
				}
			}
			if aID != "" {
				if got, _ := st.GetApproval(ctx, aID); got.Decision != tc.wantApproval || got.DecidedVia == nil || *got.DecidedVia != "interrupt" {
					t.Fatalf("approval=%+v want %q via interrupt", got, tc.wantApproval)
				}
			}
			if qID != "" {
				if got, _ := st.GetUserQuestion(ctx, qID); got.Status != tc.wantQuestion || got.AnsweredVia == nil || *got.AnsweredVia != "interrupt" {
					t.Fatalf("question=%+v want %q via interrupt", got, tc.wantQuestion)
				}
			}
			wantNoPendingDecisions(t, e, st, taskID)
		})
	}
}

func TestFinishUnblocksPendingDecisionWaiters(t *testing.T) {
	ctx := context.Background()
	t.Run("approval waiter and event", func(t *testing.T) {
		e, st, taskID, execID := startedTask(t)
		a := requestPendingApproval(t, e, taskID)
		waitCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		ch := make(chan store.Approval, 1)
		go func() {
			got, err := e.WaitApproval(waitCtx, a.ID, 30*time.Second)
			if err != nil {
				t.Errorf("WaitApproval: %v", err)
			}
			ch <- got
		}()
		waitCond(t, 2*time.Second, "waiter not registered", func() bool {
			e.mu.Lock()
			defer e.mu.Unlock()
			return len(e.approvalWaiters[a.ID]) > 0
		})
		if _, err := e.finishRun(ctx, taskID, execID, StatusFailed, nil, nil); err != nil {
			t.Fatal(err)
		}
		select {
		case got := <-ch:
			if got.Decision != store.DecisionExpired || got.DecidedVia == nil || *got.DecidedVia != "interrupt" {
				t.Fatalf("approval=%+v", got)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("WaitApproval stayed blocked")
		}
		var saw bool
		for _, ev := range listEvents(t, st, taskID) {
			var p struct {
				ApprovalID string `json:"approval_id"`
				Decision   string `json:"decision"`
				DecidedVia string `json:"decided_via"`
				DecidedAt  *int64 `json:"decided_at"`
			}
			if ev.Type == "approval_decided" && json.Unmarshal(ev.Payload, &p) == nil && p.ApprovalID == a.ID {
				if p.Decision != store.DecisionExpired || p.DecidedVia != "interrupt" || p.DecidedAt == nil || *p.DecidedAt == 0 {
					t.Fatalf("payload=%+v", p)
				}
				saw = true
			}
		}
		if !saw {
			t.Fatal("missing approval_decided event")
		}
	})

	t.Run("question waiter and event", func(t *testing.T) {
		e, st, taskID, execID := startedTask(t)
		q := requestPendingQuestion(t, e, taskID)
		waitCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		ch := make(chan store.UserQuestion, 1)
		go func() {
			got, err := e.WaitUserQuestion(waitCtx, q.ID, 30*time.Second)
			if err != nil {
				t.Errorf("WaitUserQuestion: %v", err)
			}
			ch <- got
		}()
		waitCond(t, 2*time.Second, "waiter not registered", func() bool {
			e.mu.Lock()
			defer e.mu.Unlock()
			return len(e.userQuestionWaiters[q.ID]) > 0
		})
		if _, err := e.finishRun(ctx, taskID, execID, StatusSucceeded, nil, nil); err != nil {
			t.Fatal(err)
		}
		select {
		case got := <-ch:
			if got.Status != store.UQStatusAnswered || got.AnsweredVia == nil || *got.AnsweredVia != "interrupt" {
				t.Fatalf("question=%+v", got)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("WaitUserQuestion stayed blocked")
		}
		var saw bool
		for _, ev := range listEvents(t, st, taskID) {
			var p struct {
				QuestionID  string          `json:"question_id"`
				Status      string          `json:"status"`
				Response    json.RawMessage `json:"response"`
				AnsweredVia string          `json:"answered_via"`
			}
			if ev.Type == "user_question_answered" && json.Unmarshal(ev.Payload, &p) == nil && p.QuestionID == q.ID {
				var resp map[string]json.RawMessage
				_ = json.Unmarshal(p.Response, &resp)
				if p.Status != store.UQStatusAnswered || p.AnsweredVia != "interrupt" || string(resp["selected"]) != "[]" {
					t.Fatalf("payload=%+v", p)
				}
				saw = true
			}
		}
		if !saw {
			t.Fatal("missing user_question_answered event")
		}
	})
}
