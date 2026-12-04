package store

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestApprovalExecutionRoundTripAndHistoricalNull(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	now := NowMilli()
	seedTask(t, s, "01EXECT01", func(tk *Task) { tk.Agent, tk.Status, tk.CreatedAt = "kin", "running", now })
	seedTask(t, s, "01HISTT01", func(tk *Task) { tk.Agent, tk.Status, tk.CreatedAt = "codex", "running", now })

	if err := s.InsertApproval(ctx, Approval{
		ID: "01EXECA01", TaskID: "01EXECT01", Kind: "tool_use",
		Payload: json.RawMessage(`{"tool_name":"Bash"}`), Decision: DecisionPending, CreatedAt: now,
		ExecutionID: ptr("01EXECRUN1"), ExecutionAgent: ptr("claude-code"), ExecutionStep: ptr(2), ExecutionModel: ptr("claude-sonnet"),
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertApproval(ctx, Approval{
		ID: "01HISTA01", TaskID: "01HISTT01", Kind: "tool_use",
		Payload: json.RawMessage(`{}`), Decision: DecisionPending, CreatedAt: now + 1,
	}); err != nil {
		t.Fatal(err)
	}

	got, err := s.GetApproval(ctx, "01EXECA01")
	if err != nil || got.ExecutionID == nil || *got.ExecutionID != "01EXECRUN1" ||
		got.ExecutionAgent == nil || *got.ExecutionAgent != "claude-code" ||
		got.ExecutionStep == nil || *got.ExecutionStep != 2 ||
		got.ExecutionModel == nil || *got.ExecutionModel != "claude-sonnet" {
		t.Fatalf("exec approval = %+v, err=%v", got, err)
	}
	list, err := s.ListApprovals(ctx, ListApprovalsOpts{Status: DecisionPending, Scope: Unscoped()})
	if err != nil || len(list) != 2 || list[1].ExecutionID == nil || *list[1].ExecutionID != "01EXECRUN1" || list[1].TaskAgent != "kin" {
		t.Fatalf("list = %+v, err=%v", list, err)
	}
	if hist, err := s.GetApproval(ctx, "01HISTA01"); err != nil ||
		hist.ExecutionID != nil || hist.ExecutionAgent != nil || hist.ExecutionStep != nil || hist.ExecutionModel != nil {
		t.Fatalf("historical null = %+v, err=%v", hist, err)
	}
}

func TestMigration009ApprovalExecutionPopulated(t *testing.T) {
	path := filepath.Join(t.TempDir(), "kin.db")
	db, err := openSQLite(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`
PRAGMA user_version = 8;
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL DEFAULT '', cwd TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '', model TEXT, session_ref TEXT, permission_mode TEXT NOT NULL DEFAULT 'default',
  status TEXT NOT NULL DEFAULT 'queued', exit_code INTEGER, tokens_in INTEGER, tokens_out INTEGER, cost_usd REAL,
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER, workspace_mode TEXT,
  workspace_source_root TEXT, workspace_root TEXT, execution_cwd TEXT, workspace_scope TEXT,
  workspace_base_oid TEXT, workspace_branch TEXT, project_id TEXT, dispatch TEXT
);
CREATE TABLE approvals (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), kind TEXT NOT NULL,
  payload TEXT NOT NULL, decision TEXT NOT NULL DEFAULT 'pending', decided_via TEXT,
  created_at INTEGER NOT NULL, decided_at INTEGER
);
INSERT INTO tasks (id, title, agent, cwd, prompt, status, created_at) VALUES ('01MIGT01', 'm', 'kin', '/tmp', 'p', 'running', 1);
INSERT INTO approvals (id, task_id, kind, payload, decision, created_at) VALUES ('01MIGA01', '01MIGT01', 'tool_use', '{}', 'pending', 1);`); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	_ = db.Close()

	s := reopenTestStore(t, path)
	if schemaVersionOf(t, s) != schemaVersion {
		t.Fatalf("version = %d", schemaVersionOf(t, s))
	}
	ctx := context.Background()
	if got, err := s.GetApproval(ctx, "01MIGA01"); err != nil || got.ExecutionID != nil || got.ExecutionAgent != nil {
		t.Fatalf("historical row = %+v, err=%v", got, err)
	}
	if err := s.InsertApproval(ctx, Approval{
		ID: "01NEWA01", TaskID: "01MIGT01", Kind: "tool_use", Payload: json.RawMessage(`{}`), Decision: DecisionPending,
		CreatedAt: 2, ExecutionID: ptr("01NEWEXEC1"), ExecutionAgent: ptr("codex"),
	}); err != nil {
		t.Fatal(err)
	}
	if got2, err := s.GetApproval(ctx, "01NEWA01"); err != nil || got2.ExecutionID == nil || *got2.ExecutionID != "01NEWEXEC1" {
		t.Fatalf("new row = %+v, err=%v", got2, err)
	}
}
