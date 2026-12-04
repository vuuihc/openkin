package store

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

func TestUserQuestionCRUDAndExecutionIdentity(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedTask(t, s, "01UQT1", func(tk *Task) { tk.Title, tk.Status = "ask auth", "running" })
	seedTask(t, s, "01UQT2", func(tk *Task) { tk.Status = "running" })

	payload := json.RawMessage(`{"question":"Which auth?","header":"Auth method","options":[{"label":"JWT"},{"label":"Session"}],"multi_select":false}`)
	if err := s.InsertUserQuestion(ctx, UserQuestion{
		ID: "01UQ1", TaskID: "01UQT1", Payload: payload, CreatedAt: 1000,
		ExecutionID: ptr("01UQEXEC1"), ExecutionAgent: ptr("claude-code"), ExecutionStep: ptr(2), ExecutionModel: ptr("claude-sonnet"),
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertUserQuestion(ctx, UserQuestion{
		ID: "01UQ2", TaskID: "01UQT1", Payload: json.RawMessage(`{"question":"B?"}`),
		Status: UQStatusAnswered, CreatedAt: 5000, Response: json.RawMessage(`{"selected":["1"]}`),
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertUserQuestion(ctx, UserQuestion{
		ID: "01UQ3", TaskID: "01UQT2", Payload: json.RawMessage(`{"question":"C?"}`), CreatedAt: 500,
	}); err != nil {
		t.Fatal(err)
	}

	got1, err := s.GetUserQuestion(ctx, "01UQ1")
	if err != nil || got1.Status != UQStatusPending || string(got1.Payload) != string(payload) ||
		got1.Response != nil || got1.AnsweredVia != nil || got1.AnsweredAt != nil ||
		got1.ExecutionID == nil || *got1.ExecutionID != "01UQEXEC1" ||
		got1.ExecutionAgent == nil || *got1.ExecutionAgent != "claude-code" ||
		got1.ExecutionStep == nil || *got1.ExecutionStep != 2 ||
		got1.ExecutionModel == nil || *got1.ExecutionModel != "claude-sonnet" {
		t.Fatalf("get 01UQ1 = %+v, err=%v", got1, err)
	}

	if got3, err := s.GetUserQuestion(ctx, "01UQ3"); err != nil ||
		got3.ExecutionID != nil || got3.ExecutionAgent != nil || got3.ExecutionStep != nil || got3.ExecutionModel != nil {
		t.Fatalf("historical null execution = %+v, err=%v", got3, err)
	}

	pending, err := s.ListUserQuestions(ctx, ListUserQuestionsOpts{Status: UQStatusPending, Scope: Unscoped()})
	if err != nil || len(pending) != 2 || pending[0].ID != "01UQ1" || pending[0].TaskTitle != "ask auth" ||
		pending[0].TaskAgent != "claude-code" || pending[0].ExecutionID == nil || *pending[0].ExecutionID != "01UQEXEC1" {
		t.Fatalf("pending = %+v, err=%v", pending, err)
	}
	if all, err := s.ListUserQuestions(ctx, ListUserQuestionsOpts{Scope: Unscoped()}); err != nil || len(all) != 3 || all[0].ID != "01UQ2" {
		t.Fatalf("all = %+v, err=%v", all, err)
	}
	if forTask, err := s.ListPendingUserQuestionsForTask(ctx, "01UQT1"); err != nil || len(forTask) != 1 || forTask[0].ID != "01UQ1" {
		t.Fatalf("forTask = %+v, err=%v", forTask, err)
	}
	if older, err := s.ListPendingUserQuestionsOlderThan(ctx, 2000); err != nil || len(older) != 2 {
		t.Fatalf("older = %+v, err=%v", older, err)
	}
	if n, err := s.CountUserQuestions(ctx, UQStatusPending); err != nil || n != 2 {
		t.Fatalf("count pending = %d, err=%v", n, err)
	}
}

func TestUserQuestionAnswerAndExpireTransitions(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedTask(t, s, "01UQT1", func(tk *Task) { tk.Status = "running" })
	for _, id := range []string{"01UQA", "01UQE"} {
		if err := s.InsertUserQuestion(ctx, UserQuestion{
			ID: id, TaskID: "01UQT1", Payload: json.RawMessage(`{"question":"Pick"}`), CreatedAt: 1000,
		}); err != nil {
			t.Fatal(err)
		}
	}

	resp := json.RawMessage(`{"selected":["JWT"],"other_text":""}`)
	ans, err := s.AnswerUserQuestion(ctx, "01UQA", resp, "web", 1010)
	if err != nil || ans.Status != UQStatusAnswered || string(ans.Response) != string(resp) ||
		ans.AnsweredVia == nil || *ans.AnsweredVia != "web" || ans.AnsweredAt == nil || *ans.AnsweredAt != 1010 {
		t.Fatalf("answer = %+v, err=%v", ans, err)
	}
	if _, err := s.AnswerUserQuestion(ctx, "01UQA", resp, "web", 1020); !errors.Is(err, ErrAlreadyAnswered) {
		t.Fatalf("second answer = %v, want ErrAlreadyAnswered", err)
	}
	if _, err := s.AnswerUserQuestion(ctx, "missing", resp, "web", 1020); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing answer = %v, want ErrNotFound", err)
	}

	exp, err := s.ExpireUserQuestion(ctx, "01UQE", "timeout", 1100)
	if err != nil || exp.Status != UQStatusExpired || exp.AnsweredVia == nil || *exp.AnsweredVia != "timeout" {
		t.Fatalf("expire = %+v, err=%v", exp, err)
	}
	if _, err := s.ExpireUserQuestion(ctx, "01UQE", "timeout", 1200); !errors.Is(err, ErrAlreadyAnswered) {
		t.Fatalf("second expire = %v, want ErrAlreadyAnswered", err)
	}
}
