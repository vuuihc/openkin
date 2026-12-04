package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestCheckpointCRUDAndWorkspaceIsolation(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	task := seedTask(t, s, "01CHK01", func(tk *Task) { tk.Status = "queued" })

	cp1 := TaskCheckpoint{TaskID: task.ID, EventSeq: 1, HeadOID: "aaa", TreeOID: "t1", SizeBytes: 10, CreatedAt: NowMilli(), WorkspaceID: "ws:g1"}
	cp2 := TaskCheckpoint{TaskID: task.ID, EventSeq: 5, HeadOID: "bbb", TreeOID: "t2", SizeBytes: 20, CreatedAt: NowMilli()}
	for _, cp := range []TaskCheckpoint{cp1, cp2} {
		if err := s.PutCheckpoint(ctx, cp); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := s.GetCheckpoint(ctx, task.ID, 1); err != nil || got.TreeOID != "t1" || got.HeadOID != "aaa" || got.WorkspaceID != "ws:g1" {
		t.Fatalf("get = %+v, err=%v", got, err)
	}

	// Upsert preserves/updates fields.
	cp1.HeadOID, cp1.TreeOID = "aab", "t1b"
	if err := s.PutCheckpoint(ctx, cp1); err != nil {
		t.Fatal(err)
	}
	if got, err := s.GetCheckpoint(ctx, task.ID, 1); err != nil || got.TreeOID != "t1b" || got.HeadOID != "aab" || got.WorkspaceID != "ws:g1" {
		t.Fatalf("upsert = %+v, err=%v", got, err)
	}

	if _, err := s.GetCheckpointForWorkspace(ctx, task.ID, 1, "ws:g1"); err != nil {
		t.Fatalf("GetCheckpointForWorkspace match err=%v", err)
	}
	if _, err := s.GetCheckpointForWorkspace(ctx, task.ID, 1, "ws:other"); err == nil {
		t.Fatal("expected error for mismatched workspace_id")
	}

	for _, tc := range []struct{ seq, want int }{
		{4, 1},
		{5, 5},
	} {
		if at, err := s.GetCheckpointAtOrBefore(ctx, task.ID, tc.seq); err != nil || at.EventSeq != tc.want {
			t.Fatalf("AtOrBefore(%d) = %+v, err=%v", tc.seq, at, err)
		}
	}
	if init, err := s.GetInitialCheckpoint(ctx, task.ID); err != nil || init.EventSeq != 1 {
		t.Fatalf("init = %+v, err=%v", init, err)
	}
	if list, err := s.ListCheckpoints(ctx, task.ID); err != nil || len(list) != 2 || list[0].EventSeq != 1 || list[1].EventSeq != 5 {
		t.Fatalf("list = %+v, err=%v", list, err)
	}
	if err := s.DeleteCheckpointsFrom(ctx, task.ID, 5); err != nil {
		t.Fatal(err)
	}
	if list, err := s.ListCheckpoints(ctx, task.ID); err != nil || len(list) != 1 || list[0].EventSeq != 1 {
		t.Fatalf("after delete = %+v, err=%v", list, err)
	}
	if _, err := s.GetCheckpoint(ctx, task.ID, 99); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing err = %v, want ErrNotFound", err)
	}
}

func TestCheckpointV5MigrationsAndEffectiveCwd(t *testing.T) {
	ctx := context.Background()

	t.Run("fresh workspace defaults EffectiveCwd and idempotent reopen", func(t *testing.T) {
		s, path := openTempStore(t)
		task := seedTask(t, s, "01MIGWS01", func(tk *Task) { tk.Cwd, tk.Status = "/proj", "queued" })
		got, err := s.GetTask(ctx, task.ID)
		if err != nil || got.WorkspaceMode != "shared" || got.WorkspaceScope != "." || got.EffectiveCwd() != "/proj" {
			t.Fatalf("defaults = %+v, err=%v", got, err)
		}
		got.ExecutionCwd = "/proj/wt/sub"
		if got.EffectiveCwd() != "/proj/wt/sub" {
			t.Fatalf("EffectiveCwd with exec = %q", got.EffectiveCwd())
		}
		if !tableExists(t, s, "task_checkpoints") || schemaVersionOf(t, s) != schemaVersion {
			t.Fatalf("schema check failed")
		}
		reopened := reopenAfterSQL(t, s, path, ``)
		if got2, err := reopened.GetTask(ctx, task.ID); err != nil || got2.Cwd != "/proj" {
			t.Fatalf("reopen = %+v, err=%v", got2, err)
		}
	})

	t.Run("populated v5 DB upgrades cleanly", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		db, err := openSQLite(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, agent TEXT NOT NULL, cwd TEXT NOT NULL, prompt TEXT NOT NULL,
  model TEXT, session_ref TEXT, status TEXT NOT NULL, exit_code INTEGER,
  tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, cost_usd REAL,
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
  permission_mode TEXT NOT NULL DEFAULT 'default', dispatch TEXT
);
CREATE TABLE events (
  task_id TEXT NOT NULL REFERENCES tasks(id), seq INTEGER NOT NULL, ts INTEGER NOT NULL,
  type TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (task_id, seq)
);
CREATE TABLE usage_records (
  task_id TEXT NOT NULL, event_seq INTEGER NOT NULL, occurred_at INTEGER NOT NULL, agent TEXT NOT NULL,
  provider TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER, reasoning_output_tokens INTEGER,
  cache_read_tokens INTEGER, cache_write_tokens INTEGER, cost_usd REAL,
  cost_source TEXT NOT NULL, cache_status TEXT NOT NULL, input_semantics TEXT NOT NULL,
  PRIMARY KEY (task_id, event_seq)
);
INSERT INTO tasks (id, title, agent, cwd, prompt, status, created_at) VALUES ('01OLDV5', 'old', 'claude-code', '/old', 'hi', 'succeeded', 1);
INSERT INTO events (task_id, seq, ts, type, payload) VALUES ('01OLDV5', 1, 1, 'message', '{}');
PRAGMA user_version = 5;`); err != nil {
			_ = db.Close()
			t.Fatal(err)
		}
		_ = db.Close()

		s := reopenTestStore(t, path)
		if schemaVersionOf(t, s) != schemaVersion {
			t.Fatalf("version = %d, want %d", schemaVersionOf(t, s), schemaVersion)
		}
		if got, err := s.GetTask(ctx, "01OLDV5"); err != nil || got.WorkspaceMode != "shared" || got.ExecutionCwd != "" || got.EffectiveCwd() != "/old" {
			t.Fatalf("upgraded task = %+v, err=%v", got, err)
		}
		if evs, err := s.ListEvents(ctx, "01OLDV5", 0); err != nil || len(evs) != 1 {
			t.Fatalf("events = %+v, err=%v", evs, err)
		}
	})
}
