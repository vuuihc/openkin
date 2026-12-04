package store

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

func TestApplyRetryMutation(t *testing.T) {
	ctx := context.Background()

	t.Run("rolls back on workspace or discard failure", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "01RETRY01", func(tk *Task) { tk.Agent, tk.Prompt = "codex", "before" })
		ev, err := s.AppendEvent(ctx, "01RETRY01", "message", json.RawMessage(`{"role":"user","text":"before"}`))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.ApplyRetryMutation(ctx, RetryMutation{
			TaskID: "01RETRY01", FromSeq: ev.Seq, Prompt: "after",
			UserPayload:  json.RawMessage(`{"role":"user","text":"after"}`),
			NewWorkspace: &WorkspaceGeneration{ID: "wrong:g2", TaskID: "different-task", Generation: 2, State: WorkspaceActive},
		}); err == nil {
			t.Fatal("expected workspace failure")
		}
		if got, _ := s.GetTask(ctx, "01RETRY01"); got.EventEpoch != 0 || got.Status != "succeeded" || got.Prompt != "before" {
			t.Fatalf("task changed after rollback: %+v", got)
		}
		if evs, _ := s.ListEvents(ctx, "01RETRY01", 0); len(evs) != 1 {
			t.Fatalf("events changed after rollback: %+v", evs)
		}

		if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "01RETRY01", Prompt: "queued", UserSeq: ev.Seq}); err != nil {
			t.Fatal(err)
		}
		failErrorEventWrites(t, s)
		if _, err := s.ApplyRetryMutation(ctx, RetryMutation{
			TaskID: "01RETRY01", FromSeq: ev.Seq, Prompt: "start",
			UserPayload: json.RawMessage(`{"role":"user","text":"start"}`),
		}); err == nil {
			t.Fatal("expected discard trigger failure")
		}
		if left, _ := s.ListPendingPrompts(ctx, "01RETRY01"); len(left) != 1 {
			t.Fatalf("pending prompts changed after rollback: %+v", left)
		}
		if evs, _ := s.ListEvents(ctx, "01RETRY01", 0); len(evs) != 1 {
			t.Fatalf("events changed after discard rollback: %+v", evs)
		}
	})

	t.Run("rejects stale epoch and reactivates blocked workspace", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "01RETRY02", func(tk *Task) { tk.Agent, tk.Status, tk.Prompt = "codex", "failed", "before" })
		ev, err := s.AppendEvent(ctx, "01RETRY02", "message", json.RawMessage(`{"role":"user"}`))
		if err != nil {
			t.Fatal(err)
		}
		now := NowMilli()
		ws := WorkspaceGeneration{
			ID: "01RETRY02:g1", TaskID: "01RETRY02", Generation: 1, State: WorkspaceMergeBlocked,
			SourceRoot: "/tmp", Scope: ".", PhysicalRoot: "/tmp/wt", ExecutionCwd: "/tmp/wt",
			ReviewBaseOID: "review", FinalHeadOID: "head", FinalTreeOID: "tree",
			CompletedExecutionID: "exec", FailureReason: "conflict", CreatedAt: now, UpdatedAt: now,
		}
		if _, err := s.InsertWorkspaceAsCurrent(ctx, ws); err != nil {
			t.Fatal(err)
		}

		m := RetryMutation{
			TaskID: "01RETRY02", FromSeq: ev.Seq, ExpectedEventEpoch: 0,
			Prompt: "after", UserPayload: json.RawMessage(`{"role":"user","text":"after"}`),
			WorkspaceID: ws.ID, ActivateWorkspaceID: ws.ID,
		}
		res, err := s.ApplyRetryMutation(ctx, m)
		if err != nil || res.WorkspaceEvent == nil || res.WorkspaceEvent.Type != "workspace_active" {
			t.Fatalf("first retry = %+v, err=%v", res, err)
		}
		if got, err := s.GetWorkspace(ctx, ws.ID); err != nil || got.State != WorkspaceActive ||
			got.ReviewBaseOID != "" || got.FinalHeadOID != "" || got.FinalTreeOID != "" ||
			got.CompletedExecutionID != "" || got.FailureReason != "" {
			t.Fatalf("workspace not cleanly reactivated: %+v, err=%v", got, err)
		}
		if _, err := s.ApplyRetryMutation(ctx, m); !errors.Is(err, ErrConflict) {
			t.Fatalf("stale retry err = %v, want ErrConflict", err)
		}
		if updated, _ := s.GetTask(ctx, "01RETRY02"); updated.EventEpoch != 1 {
			t.Fatalf("event_epoch = %d, want 1", updated.EventEpoch)
		}
	})
}

func TestRetryRestoreLifecycleAndMigration(t *testing.T) {
	ctx := context.Background()

	t.Run("migration 016", func(t *testing.T) {
		s, path := openTempStore(t)
		up := reopenAfterSQL(t, s, path, `DROP TABLE retry_restore_intents; PRAGMA user_version = 15;`)
		if schemaVersionOf(t, up) != schemaVersion || !tableExists(t, up, "retry_restore_intents") {
			t.Fatalf("migration 016 failed: version=%d", schemaVersionOf(t, up))
		}
	})

	t.Run("reservation completion and start", func(t *testing.T) {
		s := openTestStore(t)
		task := seedTask(t, s, "01RETRYINT01", func(tk *Task) { tk.Agent, tk.Status, tk.Prompt = "codex", "failed", "before" })
		ev, err := s.AppendEvent(ctx, task.ID, "message", json.RawMessage(`{"role":"user"}`))
		if err != nil {
			t.Fatal(err)
		}
		now := NowMilli()
		ws := WorkspaceGeneration{
			ID: task.ID + ":g1", TaskID: task.ID, Generation: 1, State: WorkspaceActive,
			SourceRoot: "/repo", Scope: ".", TargetBranch: "main", WorkspaceBranch: "kin/task/retry/g1",
			PhysicalRoot: "/worktree", ExecutionCwd: "/worktree", BaseOID: "base", CreatedAt: now, UpdatedAt: now,
		}
		if _, err := s.InsertWorkspaceAsCurrent(ctx, ws); err != nil {
			t.Fatal(err)
		}
		intent := RetryRestoreIntent{
			TaskID: task.ID, RestoreFiles: true, FromSeq: ev.Seq, Prompt: "after",
			UserPayload:        json.RawMessage(`{"role":"user","text":"after"}`),
			Checkpoint:         TaskCheckpoint{TaskID: task.ID, EventSeq: ev.Seq, HeadOID: "head", TreeOID: "tree", WorkspaceID: "prior:g1"},
			RollbackCheckpoint: TaskCheckpoint{TaskID: task.ID, HeadOID: "current-head", TreeOID: "old-tree"},
			Target:             ws,
		}
		if err := s.BeginRetryRestore(ctx, intent); err != nil {
			t.Fatal(err)
		}
		if reserved, _ := s.GetTask(ctx, task.ID); reserved.Status != "retrying" || reserved.EventEpoch != 0 {
			t.Fatalf("reserved = %+v", reserved)
		}
		if err := s.BeginRetryRestore(ctx, intent); !errors.Is(err, ErrConflict) {
			t.Fatalf("concurrent begin = %v, want ErrConflict", err)
		}
		res, err := s.CompleteRetryRestore(ctx, task.ID)
		if err != nil || res.Task.Status != "queued" || res.Task.EventEpoch != 1 {
			t.Fatalf("complete = %+v, err=%v", res, err)
		}
		if _, err := s.GetRetryRestoreIntent(ctx, task.ID); err != nil {
			t.Fatalf("intent missing before start: %v", err)
		}
		if orphaned, err := s.FailOrphaned(ctx); err != nil || len(orphaned) != 0 {
			t.Fatalf("committed retry failed as orphaned: %v, err=%v", orphaned, err)
		}
		if started, err := s.StartQueuedTask(ctx, task.ID, NowMilli()); err != nil || started.Status != "running" {
			t.Fatalf("start = %+v, err=%v", started, err)
		}
		if _, err := s.GetRetryRestoreIntent(ctx, task.ID); !errors.Is(err, ErrNotFound) {
			t.Fatalf("intent after start = %v, want ErrNotFound", err)
		}
		if turn, err := s.GetTurnWorkspace(ctx, task.ID, res.UserEvent.Seq); err != nil || turn.WorkspaceID == nil || *turn.WorkspaceID != ws.ID {
			t.Fatalf("turn = %+v, err=%v", turn, err)
		}
		if cp, err := s.GetCheckpointForWorkspace(ctx, task.ID, res.UserEvent.Seq, ws.ID); err != nil ||
			cp.HeadOID != intent.RollbackCheckpoint.HeadOID || cp.TreeOID != intent.Checkpoint.TreeOID {
			t.Fatalf("replayed checkpoint = %+v, err=%v", cp, err)
		}
	})

	t.Run("completion rolls back as a unit on conflict", func(t *testing.T) {
		s := openTestStore(t)
		task := seedTask(t, s, "01RETRYCOMP01", func(tk *Task) { tk.Agent, tk.Cwd, tk.Status = "codex", "/repo", "failed" })
		ev, err := s.AppendEvent(ctx, task.ID, "message", json.RawMessage(`{"role":"user"}`))
		if err != nil {
			t.Fatal(err)
		}
		now := NowMilli()
		target := WorkspaceGeneration{
			ID: task.ID + ":g1", TaskID: task.ID, Generation: 1, State: WorkspaceProvisioning,
			SourceRoot: "/repo", Scope: ".", TargetBranch: "main", BaseOID: "base", CreatedAt: now, UpdatedAt: now,
		}
		if err := s.BeginRetryRestore(ctx, RetryRestoreIntent{
			TaskID: task.ID, RestoreFiles: true, FromSeq: ev.Seq, Prompt: "after",
			UserPayload: json.RawMessage(`{"role":"user"}`),
			Checkpoint:  TaskCheckpoint{TaskID: task.ID, EventSeq: ev.Seq, HeadOID: "head", TreeOID: "tree"},
			Target:      target, TargetIsNew: true,
		}); err != nil {
			t.Fatal(err)
		}
		target.State, target.PhysicalRoot, target.ExecutionCwd, target.WorkspaceBranch = WorkspaceActive, "/wt", "/wt", "kin/task/retry/g1"
		if err := s.MarkRetryRestoreTargetPrepared(ctx, task.ID, target); err != nil {
			t.Fatal(err)
		}
		if _, err := s.DB().Exec(`UPDATE task_workspaces SET state = 'ready' WHERE id = ?`, target.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := s.CompleteRetryRestore(ctx, task.ID); !errors.Is(err, ErrConflict) {
			t.Fatalf("completion = %v, want ErrConflict", err)
		}
		if got, _ := s.GetTask(ctx, task.ID); got.Status != "retrying" || got.EventEpoch != 0 {
			t.Fatalf("task changed after conflict: %+v", got)
		}
		if evs, _ := s.ListEvents(ctx, task.ID, 0); len(evs) != 1 || evs[0].Seq != ev.Seq {
			t.Fatalf("events changed after conflict: %+v", evs)
		}
		if _, err := s.GetRetryRestoreIntent(ctx, task.ID); err != nil {
			t.Fatalf("intent cleared after conflict: %v", err)
		}
	})
}
