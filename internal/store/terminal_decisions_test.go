package store

import (
	"context"
	"encoding/json"
	"testing"
)

func TestFinishTaskReportingPendingSettlesPendingDecisions(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedTask(t, s, "task-ended", func(tk *Task) { tk.Status = "running" })

	if err := s.InsertApproval(ctx, Approval{
		ID: "appr-ended", TaskID: "task-ended", Kind: "tool_use",
		Payload: json.RawMessage(`{"tool_name":"Write"}`), Decision: DecisionPending, CreatedAt: NowMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertUserQuestion(ctx, UserQuestion{
		ID: "question-ended", TaskID: "task-ended",
		Payload: json.RawMessage(`{"question":"Which auth?"}`), Status: UQStatusPending, CreatedAt: NowMilli(),
	}); err != nil {
		t.Fatal(err)
	}

	settledAt := NowMilli()
	if _, err := s.FinishTaskReportingPending(ctx, "task-ended", "failed", settledAt, nil, nil, "the turn ended"); err != nil {
		t.Fatal(err)
	}
	if task, _ := s.GetTask(ctx, "task-ended"); task.Status != "failed" {
		t.Fatalf("status = %s", task.Status)
	}
	if p, _ := s.ListPendingForTask(ctx, "task-ended"); len(p) != 0 {
		t.Fatalf("pending approvals = %+v", p)
	}
	if p, _ := s.ListPendingUserQuestionsForTask(ctx, "task-ended"); len(p) != 0 {
		t.Fatalf("pending questions = %+v", p)
	}
	if a, err := s.GetApproval(ctx, "appr-ended"); err != nil || a.Decision != DecisionExpired ||
		a.DecidedVia == nil || *a.DecidedVia != "interrupt" || a.DecidedAt == nil || *a.DecidedAt != settledAt {
		t.Fatalf("approval = %+v, err=%v", a, err)
	}
	if q, err := s.GetUserQuestion(ctx, "question-ended"); err != nil || q.Status != UQStatusAnswered ||
		q.AnsweredVia == nil || *q.AnsweredVia != "interrupt" || string(q.Response) != `{"selected":[]}` {
		t.Fatalf("question = %+v, err=%v", q, err)
	}
	for _, a := range func() []Approval {
		r, _ := s.ListApprovals(ctx, ListApprovalsOpts{Status: DecisionPending, Scope: Unscoped()})
		return r
	}() {
		if a.TaskID == "task-ended" {
			t.Fatalf("ended task approval still pending: %+v", a)
		}
	}
	for _, q := range func() []UserQuestion {
		r, _ := s.ListUserQuestions(ctx, ListUserQuestionsOpts{Status: UQStatusPending, Scope: Unscoped()})
		return r
	}() {
		if q.TaskID == "task-ended" {
			t.Fatalf("ended task question still pending: %+v", q)
		}
	}
}
