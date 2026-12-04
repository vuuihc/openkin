package store

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

func TestMigration013BackfillsLegacyWorktree(t *testing.T) {
	path := filepath.Join(t.TempDir(), "kin.db")
	db, err := openSQLite(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`
PRAGMA user_version = 12;
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, agent TEXT NOT NULL, cwd TEXT NOT NULL, prompt TEXT NOT NULL,
  model TEXT, session_ref TEXT, status TEXT NOT NULL, exit_code INTEGER, tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0, cost_usd REAL, created_at INTEGER NOT NULL, started_at INTEGER,
  finished_at INTEGER, permission_mode TEXT NOT NULL DEFAULT 'default', workspace_mode TEXT NOT NULL DEFAULT 'shared',
  workspace_source_root TEXT NOT NULL DEFAULT '', workspace_root TEXT NOT NULL DEFAULT '',
  execution_cwd TEXT NOT NULL DEFAULT '', workspace_scope TEXT NOT NULL DEFAULT '.',
  workspace_base_oid TEXT NOT NULL DEFAULT '', workspace_branch TEXT NOT NULL DEFAULT '',
  project_id TEXT, routine_id TEXT, routine_noteworthy INTEGER NOT NULL DEFAULT 0,
  routine_tldr TEXT NOT NULL DEFAULT '', routine_unread INTEGER NOT NULL DEFAULT 0, dispatch TEXT
);
CREATE TABLE events (
  task_id TEXT NOT NULL REFERENCES tasks(id), seq INTEGER NOT NULL, ts INTEGER NOT NULL,
  type TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (task_id, seq)
);
CREATE TABLE task_checkpoints (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, event_seq INTEGER NOT NULL,
  head_oid TEXT NOT NULL, tree_oid TEXT NOT NULL, size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, PRIMARY KEY (task_id, event_seq)
);
INSERT INTO tasks (id, title, agent, cwd, prompt, status, created_at,
  workspace_mode, workspace_source_root, workspace_root, execution_cwd,
  workspace_scope, workspace_base_oid, workspace_branch)
VALUES ('01LEGACYTK01', 'legacy worktree', 'kin', '/tmp', 'p', 'done', 1000,
  'worktree', '/repo', '/tmp/.kin/wt-abc', '/tmp/.kin/wt-abc', '.', 'abc123', 'feat/t1'),
  ('01SHAREDTK01', 'shared task', 'kin', '/tmp', 'p', 'done', 1000, 'shared', '', '', '', '.', '', '');
INSERT INTO events (task_id, seq, ts, type, payload)
VALUES ('01LEGACYTK01', 0, 1000, 'user', '"hello"'), ('01SHAREDTK01', 0, 1000, 'user', '"hello"');
INSERT INTO task_checkpoints (task_id, event_seq, head_oid, tree_oid, size_bytes, created_at)
VALUES ('01LEGACYTK01', 0, 'abc123', 'tree1', 100, 1000);`); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	s := reopenTestStore(t, path)
	ctx := context.Background()
	if v := schemaVersionOf(t, s); v != schemaVersion {
		t.Fatalf("user_version=%d want %d", v, schemaVersion)
	}
	var eventEpoch int64
	if err := s.DB().QueryRow(`SELECT event_epoch FROM tasks WHERE id = '01LEGACYTK01'`).Scan(&eventEpoch); err != nil || eventEpoch != 0 {
		t.Fatalf("event_epoch=%d err=%v", eventEpoch, err)
	}
	ws, err := s.GetCurrentWorkspace(ctx, "01LEGACYTK01")
	if err != nil || ws.State != WorkspaceLegacyPending || ws.Generation != 1 || ws.ID != "01LEGACYTK01:g1" ||
		ws.SourceRoot != "/repo" || ws.PhysicalRoot != "/tmp/.kin/wt-abc" {
		t.Fatalf("legacy ws = %+v, err=%v", ws, err)
	}
	cp, err := s.GetCheckpoint(ctx, "01LEGACYTK01", 0)
	if err != nil || cp.WorkspaceID != "01LEGACYTK01:g1" {
		t.Fatalf("checkpoint = %+v, err=%v", cp, err)
	}
	shared, err := s.GetTask(ctx, "01SHAREDTK01")
	if err != nil || shared.WorkspacePolicy != "shared" || shared.CurrentWorkspaceID != "" {
		t.Fatalf("shared = %+v, err=%v", shared, err)
	}
}

func TestWorkspaceGenerationLifecycleAndConstraints(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)

	t1 := seedTask(t, s, "01WSLIFEC01", func(tk *Task) { tk.Status, tk.WorkspacePolicy = "queued", "auto" })
	ws1 := seedWorkspace(t, s, t1.ID, 1)

	if list, err := s.ListTaskWorkspaces(ctx, t1.ID); err != nil || len(list) != 1 {
		t.Fatalf("list = %+v, err=%v", list, err)
	}
	if _, err := s.GetCurrentWorkspace(ctx, t1.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("current before pointer set = %v, want ErrNotFound", err)
	}
	if err := s.SetCurrentWorkspace(ctx, t1.ID, ws1.ID); err != nil {
		t.Fatal(err)
	}
	if cur, err := s.GetCurrentWorkspace(ctx, t1.ID); err != nil || cur.ID != ws1.ID {
		t.Fatalf("cur = %+v, err=%v", cur, err)
	}

	// Only one open workspace per task until released.
	ws2 := WorkspaceGeneration{
		ID: t1.ID + ":g2", TaskID: t1.ID, Generation: 2, State: WorkspaceReady,
		SourceRoot: "/repo", Scope: ".", CreatedAt: NowMilli(), UpdatedAt: NowMilli(),
	}
	if err := s.InsertWorkspace(ctx, ws2); err == nil {
		t.Fatal("expected error for second open workspace")
	}

	if _, err := s.TransitionWorkspace(ctx, ws1.ID, []WorkspaceState{WorkspaceProvisioning}, WorkspaceReady); err != nil {
		t.Fatal(err)
	}
	if cur, err := s.GetCurrentWorkspace(ctx, t1.ID); err != nil || cur.State != WorkspaceReady {
		t.Fatalf("ready cur = %+v, err=%v", cur, err)
	}
	if _, err := s.TransitionWorkspace(ctx, ws1.ID, []WorkspaceState{WorkspaceReady}, WorkspaceReleased); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertWorkspace(ctx, ws2); err != nil {
		t.Fatalf("second workspace after release failed: %v", err)
	}
	if err := s.SetCurrentWorkspace(ctx, t1.ID, ws2.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.ClearCurrentWorkspace(ctx, t1.ID, ws2.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetCurrentWorkspace(ctx, t1.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("current after clear = %v, want ErrNotFound", err)
	}
	if list, err := s.ListTaskWorkspaces(ctx, t1.ID); err != nil || len(list) != 2 {
		t.Fatalf("expected 2 workspaces, got %d, err=%v", len(list), err)
	}

	// Atomic insert as current succeeds for valid task and rolls back for missing task.
	t2 := seedTask(t, s, "01ATOMICCUR01", func(tk *Task) { tk.Status, tk.WorkspacePolicy = "queued", "auto" })
	wsCur := WorkspaceGeneration{
		ID: t2.ID + ":g1", TaskID: t2.ID, Generation: 1, State: WorkspaceProvisioning,
		SourceRoot: "/repo", Scope: ".", CreatedAt: NowMilli(), UpdatedAt: NowMilli(),
	}
	if ev, err := s.InsertWorkspaceAsCurrent(ctx, wsCur); err != nil || ev.Type != "workspace_provisioning" {
		t.Fatalf("InsertWorkspaceAsCurrent ev=%+v err=%v", ev, err)
	}
	if cur, err := s.GetCurrentWorkspace(ctx, t2.ID); err != nil || cur.ID != wsCur.ID {
		t.Fatalf("cur = %+v, err=%v", cur, err)
	}
	missing := wsCur
	missing.ID, missing.TaskID = "missing:g1", "missing"
	if _, err := s.InsertWorkspaceAsCurrent(ctx, missing); err == nil {
		t.Fatal("expected missing task failure")
	}
	if _, err := s.GetWorkspace(ctx, missing.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("orphan workspace persisted: %v", err)
	}

	// RepairCurrentWorkspacePointers restores stranded generation.
	t3 := seedTask(t, s, "01REPAIRCUR01", func(tk *Task) { tk.Status = "queued" })
	wsStranded := seedWorkspace(t, s, t3.ID, 1, func(w *WorkspaceGeneration) { w.State = WorkspaceReady })
	if _, err := s.GetCurrentWorkspace(ctx, t3.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("current before repair = %v", err)
	}
	if err := s.RepairCurrentWorkspacePointers(ctx); err != nil {
		t.Fatal(err)
	}
	if cur, err := s.GetCurrentWorkspace(ctx, t3.ID); err != nil || cur.ID != wsStranded.ID {
		t.Fatalf("repaired current = %+v, err=%v", cur, err)
	}
}

func TestTurnWorkspacesCheckpointsAndAtomicTransitions(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	t1 := seedTask(t, s, "01TURNWS01", func(tk *Task) { tk.Status, tk.WorkspacePolicy = "running", "auto" })
	ws1 := seedWorkspace(t, s, t1.ID, 1)
	if err := s.SetCurrentWorkspace(ctx, t1.ID, ws1.ID); err != nil {
		t.Fatal(err)
	}

	// Writable and source_read_only turn mappings round-trip; invalid combos reject atomically.
	for _, tc := range []struct {
		name   string
		wsID   *string
		access string
		wantOK bool
	}{
		{"writable with workspace", &ws1.ID, "writable", true},
		{"source_read_only without workspace", nil, "source_read_only", true},
		{"source_read_only with workspace fails CHECK", &ws1.ID, "source_read_only", false},
		{"writable without workspace fails CHECK", nil, "writable", false},
	} {
		ev, tw, err := s.AppendUserEventWithTurnWorkspace(ctx, t1.ID, json.RawMessage(`"hi"`), TaskTurnWorkspace{
			TaskID: t1.ID, WorkspaceID: tc.wsID, Access: tc.access,
		})
		if (err == nil) != tc.wantOK {
			t.Fatalf("%s: err=%v wantOK=%v", tc.name, err, tc.wantOK)
		}
		if tc.wantOK {
			if tw.TaskID != t1.ID || tw.UserEventSeq != ev.Seq || tw.Access != tc.access {
				t.Fatalf("%s: tw=%+v ev=%+v", tc.name, tw, ev)
			}
			got, err := s.GetTurnWorkspace(ctx, t1.ID, ev.Seq)
			if err != nil || got.UserEventSeq != ev.Seq {
				t.Fatalf("%s: GetTurnWorkspace=%+v err=%v", tc.name, got, err)
			}
		}
	}
	if events, err := s.ListEvents(ctx, t1.ID, 0); err != nil || len(events) != 2 {
		t.Fatalf("failed turn workspace leaked events: %+v, err=%v", events, err)
	}

	// Checkpoints are scoped to their workspace.
	if err := s.PutCheckpoint(ctx, TaskCheckpoint{
		TaskID: t1.ID, EventSeq: 0, HeadOID: "abc", TreeOID: "tree", SizeBytes: 10, CreatedAt: NowMilli(), WorkspaceID: ws1.ID,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetCheckpointForWorkspace(ctx, t1.ID, 0, ws1.ID); err != nil {
		t.Fatalf("own workspace checkpoint err=%v", err)
	}
	if _, err := s.GetCheckpointForWorkspace(ctx, t1.ID, 0, "nonexistent"); err == nil {
		t.Fatal("expected error for wrong workspace_id")
	}

	// ApplyWorkspaceTransition atomically transitions state + branch, and can clear CompletedExecutionID.
	updated, ev, err := s.ApplyWorkspaceTransition(ctx, WorkspaceTransition{
		WorkspaceID: ws1.ID, TaskID: t1.ID,
		FromStates: []WorkspaceState{WorkspaceProvisioning}, ToState: WorkspaceFinalizing,
		Patch: WorkspacePatch{WorkspaceBranch: ptr("kin/task/atomic/g1"), CompletedExecutionID: ptr("exec-1")},
	})
	if err != nil || updated.State != WorkspaceFinalizing || updated.WorkspaceBranch != "kin/task/atomic/g1" ||
		updated.CompletedExecutionID != "exec-1" || ev.Type != "workspace_finalizing" {
		t.Fatalf("transition 1: updated=%+v ev=%+v err=%v", updated, ev, err)
	}
	cleared, _, err := s.ApplyWorkspaceTransition(ctx, WorkspaceTransition{
		WorkspaceID: ws1.ID, TaskID: t1.ID,
		FromStates: []WorkspaceState{WorkspaceFinalizing}, ToState: WorkspaceFinalizeBlocked,
		Patch: WorkspacePatch{CompletedExecutionID: ptr("")},
	})
	if err != nil || cleared.CompletedExecutionID != "" || cleared.State != WorkspaceFinalizeBlocked {
		t.Fatalf("clear CompletedExecutionID: cleared=%+v err=%v", cleared, err)
	}
}
