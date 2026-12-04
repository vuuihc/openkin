package store

import (
	"context"
	"encoding/json"
	"testing"
)

func TestFinishTaskReportingPending(t *testing.T) {
	ctx := context.Background()

	t.Run("writes report keeps stranded queue and advances hub_seq", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "task-report", func(tk *Task) { tk.Status = "running" })
		for _, text := range []string{"first", "second"} {
			if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-report", Prompt: text}); err != nil {
				t.Fatal(err)
			}
		}
		before, _ := s.GetTask(ctx, "task-report")
		report, err := s.FinishTaskReportingPending(ctx, "task-report", "failed", NowMilli(), nil, nil, "workspace finalization failed")
		if err != nil || !report.Written() || report.Count != 2 || report.Event.Type != "error" || report.Event.Seq != 1 {
			t.Fatalf("report = %+v, err=%v", report, err)
		}
		var payload map[string]string
		if err := json.Unmarshal(report.Event.Payload, &payload); err != nil || payload["message"] != "2 queued prompt(s) not delivered: workspace finalization failed" {
			t.Fatalf("payload = %s, err=%v", report.Event.Payload, err)
		}
		task, _ := s.GetTask(ctx, "task-report")
		if task.Status != "failed" || task.FinishedAt == nil || task.HubSeq == nil || before.HubSeq == nil || *task.HubSeq <= *before.HubSeq {
			t.Fatalf("task = %+v (before hub_seq=%v)", task, before.HubSeq)
		}
		if events, _ := s.ListEvents(ctx, "task-report", 0); len(events) != 1 || events[0].Seq != report.Event.Seq {
			t.Fatalf("events = %+v", events)
		}
		if left, _ := s.ListPendingPrompts(ctx, "task-report"); len(left) != 2 || report.AfterID != left[1].ID {
			t.Fatalf("queue = %+v, afterID=%d", left, report.AfterID)
		}
	})

	t.Run("empty queue writes no report and failed report rolls back status", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "task-quiet", func(tk *Task) { tk.Status = "running" })
		if report, err := s.FinishTaskReportingPending(ctx, "task-quiet", "canceled", NowMilli(), nil, nil, "canceled"); err != nil || report.Written() {
			t.Fatalf("quiet = %+v, err=%v", report, err)
		}
		if task, _ := s.GetTask(ctx, "task-quiet"); task.Status != "canceled" {
			t.Fatalf("quiet status = %q", task.Status)
		}
		if events, _ := s.ListEvents(ctx, "task-quiet", 0); len(events) != 0 {
			t.Fatalf("quiet events = %+v", events)
		}

		seedTask(t, s, "task-rollback", func(tk *Task) { tk.Status = "running" })
		if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-rollback", Prompt: "still mine"}); err != nil {
			t.Fatal(err)
		}
		failErrorEventWrites(t, s)
		if report, err := s.FinishTaskReportingPending(ctx, "task-rollback", "failed", NowMilli(), nil, nil, "fail"); err == nil || report.Written() {
			t.Fatalf("expected rollback, got report=%+v err=%v", report, err)
		}
		if task, _ := s.GetTask(ctx, "task-rollback"); task.Status != "running" || task.FinishedAt != nil {
			t.Fatalf("rolled-back task = %+v", task)
		}
		if events, _ := s.ListEvents(ctx, "task-rollback", 0); len(events) != 0 {
			t.Fatalf("rolled-back events = %+v", events)
		}
		if left, _ := s.ListPendingPrompts(ctx, "task-rollback"); len(left) != 1 {
			t.Fatalf("rolled-back queue = %+v", left)
		}
	})
}
