package task

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
)

func TestRequestUserQuestionTransition(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 4, longRunningAdapter())
	tk := mustCreate(t, e, CreateRequest{Prompt: "work"})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)

	busCh := e.Bus().Subscribe()
	defer e.Bus().Unsubscribe(busCh)

	q, err := e.RequestUserQuestion(ctx, CreateUserQuestionRequest{
		TaskID: tk.ID, Question: "Which auth method?", Header: "Auth method",
		Options: []UserQuestionOption{{Label: "JWT", Description: "stateless"}, {Label: "Session"}},
	})
	if err != nil || q.Status != store.UQStatusPending {
		t.Fatalf("q=%+v err=%v", q, err)
	}
	if got, _ := e.Get(ctx, tk.ID); got.Status != StatusWaitingInput {
		t.Fatalf("status=%s", got.Status)
	}
	var sawRequested bool
	for _, ev := range listEvents(t, st, tk.ID) {
		if ev.Type == "user_question_requested" {
			sawRequested = true
		}
	}
	if !sawRequested {
		t.Fatal("missing user_question_requested event")
	}

	var sawTask, sawQ bool
	deadline := time.After(time.Second)
	for !sawTask || !sawQ {
		select {
		case msg := <-busCh:
			if msg.Kind == "task_update" {
				sawTask = true
			} else if msg.Kind == "user_question_update" {
				sawQ = true
			}
		case <-deadline:
			t.Fatalf("bus: task=%v q=%v", sawTask, sawQ)
		}
	}

	ans, err := e.AnswerUserQuestion(ctx, q.ID, AnswerUserQuestionRequest{Selected: []string{"JWT"}}, "web")
	if err != nil || ans.Status != store.UQStatusAnswered {
		t.Fatalf("ans=%+v err=%v", ans, err)
	}
	if got, _ := e.Get(ctx, tk.ID); got.Status != StatusRunning {
		t.Fatalf("status=%s want running", got.Status)
	}
	if _, err := e.AnswerUserQuestion(ctx, q.ID, AnswerUserQuestionRequest{Selected: []string{"Session"}}, "web"); !errors.Is(err, ErrAlreadyAnswered) {
		t.Fatalf("second answer err=%v", err)
	}
}

func TestAnswerUserQuestionKeepsWaitingWhenOtherPending(t *testing.T) {
	ctx := context.Background()
	e, _ := testEngine(t, 4, longRunningAdapter())
	tk := mustCreate(t, e, CreateRequest{Prompt: "work"})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)

	q1, err := e.RequestUserQuestion(ctx, CreateUserQuestionRequest{
		TaskID: tk.ID, Question: "Q1?", Options: []UserQuestionOption{{Label: "A"}, {Label: "B"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	q2, err := e.RequestUserQuestion(ctx, CreateUserQuestionRequest{
		TaskID: tk.ID, Question: "Q2?", Options: []UserQuestionOption{{Label: "C"}, {Label: "D"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.AnswerUserQuestion(ctx, q1.ID, AnswerUserQuestionRequest{Selected: []string{"A"}}, "web"); err != nil {
		t.Fatal(err)
	}
	if got, _ := e.Get(ctx, tk.ID); got.Status != StatusWaitingInput {
		t.Fatalf("status=%s want waiting_input", got.Status)
	}
	if _, err := e.AnswerUserQuestion(ctx, q2.ID, AnswerUserQuestionRequest{Selected: []string{"C"}}, "web"); err != nil {
		t.Fatal(err)
	}
	if got, _ := e.Get(ctx, tk.ID); got.Status != StatusRunning {
		t.Fatalf("status=%s want running", got.Status)
	}
}

func TestWaitUserQuestionUnblocks(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name    string
		wantVia string
		trigger func(t *testing.T, e *Engine, taskID, qID string)
	}{
		{
			name: "answer", wantVia: "web",
			trigger: func(t *testing.T, e *Engine, _, qID string) {
				if _, err := e.AnswerUserQuestion(ctx, qID, AnswerUserQuestionRequest{Selected: []string{"Yes"}}, "web"); err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			name: "follow-up interrupt", wantVia: "interrupt",
			trigger: func(t *testing.T, e *Engine, taskID, _ string) {
				if _, err := e.FollowUpWith(ctx, taskID, FollowUpRequest{Prompt: "stop and do this", Interrupt: true}); err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			name: "cancel", wantVia: "interrupt",
			trigger: func(t *testing.T, e *Engine, taskID, _ string) {
				if _, err := e.Cancel(ctx, taskID); err != nil {
					t.Fatal(err)
				}
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, _ := testEngine(t, 4, longRunningAdapter())
			tk := mustCreate(t, e, CreateRequest{Prompt: "work"})
			waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
			q, err := e.RequestUserQuestion(ctx, CreateUserQuestionRequest{
				TaskID: tk.ID, Question: "Pick?", Options: []UserQuestionOption{{Label: "Yes"}, {Label: "No"}},
			})
			if err != nil {
				t.Fatal(err)
			}
			var wg sync.WaitGroup
			var waited store.UserQuestion
			var waitErr error
			wg.Add(1)
			go func() {
				defer wg.Done()
				waited, waitErr = e.WaitUserQuestion(ctx, q.ID, 5*time.Second)
			}()
			waitCond(t, 2*time.Second, "waiter not registered", func() bool {
				e.mu.Lock()
				defer e.mu.Unlock()
				return len(e.userQuestionWaiters[q.ID]) > 0
			})
			tc.trigger(t, e, tk.ID, q.ID)
			wg.Wait()
			if waitErr != nil || waited.Status != store.UQStatusAnswered || waited.AnsweredVia == nil || *waited.AnsweredVia != tc.wantVia {
				t.Fatalf("waited=%+v err=%v", waited, waitErr)
			}
			if pending, _ := e.ListUserQuestions(ctx, store.ListUserQuestionsOpts{Status: store.UQStatusPending, Scope: store.Unscoped()}); len(pending) != 0 {
				for _, p := range pending {
					if p.ID == q.ID {
						t.Fatalf("question still pending: %+v", p)
					}
				}
			}
		})
	}
}

func TestExpireStaleUserQuestionsAndTerminalAnswer(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 4, longRunningAdapter())
	base := time.Now()
	e.SetClock(func() time.Time { return base })
	tk := mustCreate(t, e, CreateRequest{Prompt: "work"})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
	q, err := e.RequestUserQuestion(ctx, CreateUserQuestionRequest{
		TaskID: tk.ID, Question: "Old?", Options: []UserQuestionOption{{Label: "A"}, {Label: "B"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	e.SetClock(func() time.Time { return base.Add(store.DefaultUserQuestionTTL + time.Minute) })
	if n, err := e.ExpireStaleUserQuestions(ctx); err != nil || n != 1 {
		t.Fatalf("expire=(%d, %v)", n, err)
	}
	if got, _ := e.GetUserQuestion(ctx, q.ID); got.Status != store.UQStatusExpired || got.AnsweredVia == nil || *got.AnsweredVia != "timeout" {
		t.Fatalf("expired=%+v", got)
	}

	// Answering after the turn ended leaves the task terminal.
	const endedID = "01ANSWERAFTEREND0000000001"
	insertTask(t, st, store.Task{ID: endedID, Agent: "kin", Status: StatusSucceeded})
	const qEndedID = "01QUESTIONAFTEREND000000001"
	if err := st.InsertUserQuestion(ctx, store.UserQuestion{
		ID: qEndedID, TaskID: endedID, Payload: json.RawMessage(`{"question":"Pick?"}`),
		Status: store.UQStatusPending, CreatedAt: store.NowMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.AnswerUserQuestion(ctx, qEndedID, AnswerUserQuestionRequest{Selected: []string{"A"}}, "web"); err != nil {
		t.Fatal(err)
	}
	if got, _ := e.Get(ctx, endedID); got.Status != StatusSucceeded {
		t.Fatalf("status=%q want succeeded", got.Status)
	}
}
