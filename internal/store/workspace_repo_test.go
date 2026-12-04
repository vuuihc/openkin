package store

import (
	"context"
	"testing"
)

func TestTaskWorkspaceRepoRoundTripAndUpgrade(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)

	if !tableColumns(t, s, "tasks")["workspace_repo"] || schemaVersionOf(t, s) != schemaVersion {
		t.Fatal("fresh install missing workspace_repo")
	}
	seedTask(t, s, "task-1", func(tk *Task) {
		tk.Cwd, tk.WorkspaceRepo, tk.WorkspaceBranch = "/work/app", "github.com/owner/app", "kin/task/1/g1"
	})
	seedTask(t, s, "task-2", func(tk *Task) { tk.Cwd = "/work/app" })

	if got, _ := s.GetTask(ctx, "task-1"); got.WorkspaceRepo != "github.com/owner/app" || got.WorkspaceBranch != "kin/task/1/g1" {
		t.Fatalf("task-1 = %+v", got)
	}
	if got, _ := s.GetTask(ctx, "task-2"); got.WorkspaceRepo != "" || got.WorkspaceBranch != "" {
		t.Fatalf("task-2 = %+v", got)
	}

	repo, branch := "github.com/owner/new", "feature/x"
	if err := s.UpdateTask(ctx, "task-1", TaskPatch{WorkspaceRepo: &repo, WorkspaceBranch: &branch}); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateTask(ctx, "task-1", TaskPatch{Title: ptr("renamed")}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.GetTask(ctx, "task-1"); got.WorkspaceRepo != repo || got.WorkspaceBranch != branch || got.Title != "renamed" || got.Cwd != "/work/app" {
		t.Fatalf("after patches = %+v", got)
	}

	// v37 upgrade adds workspace_repo and keeps pre-existing tasks.
	ts, path := openTempStore(t)
	if _, err := ts.db.ExecContext(ctx, `
		INSERT INTO tasks (id, title, agent, cwd, prompt, status, created_at, workspace_branch)
		VALUES ('task-old', 'before the upgrade', 'claude-code', '/work/app', 'hi', 'done', ?, 'main')`, NowMilli()); err != nil {
		t.Fatal(err)
	}
	up := reopenAfterSQL(t, ts, path, `ALTER TABLE tasks DROP COLUMN workspace_repo; PRAGMA user_version = 37;`)
	if schemaVersionOf(t, up) != schemaVersion || !tableColumns(t, up, "tasks")["workspace_repo"] {
		t.Fatal("v37 upgrade failed")
	}
	if got, err := up.GetTask(ctx, "task-old"); err != nil || got.Title != "before the upgrade" || got.WorkspaceBranch != "main" || got.WorkspaceRepo != "" {
		t.Fatalf("upgraded task = %+v, err=%v", got, err)
	}
}
