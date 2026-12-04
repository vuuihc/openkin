package store

import (
	"context"
	"testing"

	"github.com/vuuihc/openkin/internal/remote"
)

func TestDeviceRegistrySchemaAndMigrations(t *testing.T) {
	ctx := context.Background()

	t.Run("fresh install schema and null legacy hub_seq", func(t *testing.T) {
		s := openTestStore(t)
		if got := schemaVersionOf(t, s); got != schemaVersion {
			t.Fatalf("user_version = %d, want %d", got, schemaVersion)
		}
		for _, table := range []string{"devices", "device_agents", "workspace_anchors", "workspace_anchor_roots"} {
			if !tableExists(t, s, table) {
				t.Errorf("missing table %s", table)
			}
		}
		cols := tableColumns(t, s, "tasks")
		for _, col := range []string{"owner_user_id", "origin_device_id", "executing_device_id", "workspace_anchor_id", "hub_seq"} {
			if !cols[col] {
				t.Errorf("missing tasks.%s", col)
			}
		}
		if _, err := s.db.ExecContext(ctx, `
			INSERT INTO tasks (id, title, agent, cwd, prompt, status, created_at)
			VALUES ('task-1', 'no cursor yet', 'kin', '/tmp', 'hi', 'done', ?)`, NowMilli()); err != nil {
			t.Fatal(err)
		}
		var hubSeq *int64
		if err := s.db.QueryRowContext(ctx, `SELECT hub_seq FROM tasks WHERE id = 'task-1'`).Scan(&hubSeq); err != nil || hubSeq != nil {
			t.Fatalf("hub_seq = %v, err=%v", hubSeq, err)
		}
	})

	t.Run("upgrade from v33 to device registry preserves tasks and paired credentials", func(t *testing.T) {
		s, path := openTempStore(t)
		now := NowMilli()
		if err := s.InsertDeviceCredential(ctx, DeviceCredential{
			ID: "ios-paired", TokenHash: remote.HashToken("paired"), Label: "phone", CreatedAt: now,
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := s.db.ExecContext(ctx, `
			INSERT INTO tasks (id, title, agent, cwd, prompt, status, created_at)
			VALUES ('task-1', 'before the upgrade', 'kin', '/tmp', 'hi', 'done', ?)`, now); err != nil {
			t.Fatal(err)
		}
		up := reopenAfterSQL(t, s, path, `
			DROP INDEX IF EXISTS idx_tasks_hub_seq;
			DROP INDEX IF EXISTS idx_tasks_owner_created;
			DROP INDEX IF EXISTS idx_tasks_owner_hub_seq;
			DROP INDEX IF EXISTS idx_task_tombstones_owner_seq;
			ALTER TABLE tasks DROP COLUMN owner_user_id;
			ALTER TABLE task_tombstones DROP COLUMN owner_user_id;
			ALTER TABLE tasks DROP COLUMN origin_device_id;
			ALTER TABLE tasks DROP COLUMN executing_device_id;
			ALTER TABLE tasks DROP COLUMN workspace_anchor_id;
			ALTER TABLE tasks DROP COLUMN hub_seq;
			DROP TABLE workspace_anchor_roots;
			DROP TABLE workspace_anchors;
			DROP TABLE device_agents;
			DROP TABLE devices;
			PRAGMA user_version = 33;`)
		if schemaVersionOf(t, up) != schemaVersion || !tableExists(t, up, "devices") || !tableColumns(t, up, "tasks")["hub_seq"] {
			t.Fatal("v33 upgrade incomplete")
		}
		var title, label, role string
		if err := up.db.QueryRowContext(ctx, `SELECT title FROM tasks WHERE id = 'task-1'`).Scan(&title); err != nil || title != "before the upgrade" {
			t.Fatalf("task title = %q, err=%v", title, err)
		}
		if err := up.db.QueryRowContext(ctx, `SELECT label, role FROM devices WHERE id = 'ios-paired'`).Scan(&label, &role); err != nil || label != "phone" || role != "node" {
			t.Fatalf("device = %q/%q, err=%v", label, role, err)
		}
	})

	t.Run("upgrade from v35 device-scoped agent_sessions is idempotent", func(t *testing.T) {
		s, path := openTempStore(t)
		if _, err := s.db.ExecContext(ctx, `
			INSERT INTO tasks (id, title, agent, cwd, prompt, status, created_at)
			VALUES ('task-1', 'before', 'claude-code', '/code/openkin', 'hi', 'succeeded', ?)`, NowMilli()); err != nil {
			t.Fatal(err)
		}
		up := reopenAfterSQL(t, s, path, `
			DROP TABLE agent_sessions;
			CREATE TABLE agent_sessions (
			  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, external_ref TEXT NOT NULL,
			  source_uri TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', cwd TEXT NOT NULL DEFAULT '',
			  status TEXT NOT NULL DEFAULT 'unknown', capabilities TEXT NOT NULL DEFAULT '[]',
			  metadata TEXT NOT NULL DEFAULT '{}', source_cursor TEXT NOT NULL DEFAULT '',
			  content_digest TEXT NOT NULL DEFAULT '', first_seen_at INTEGER NOT NULL,
			  last_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(agent_id, external_ref)
			);
			INSERT INTO agent_sessions (id, agent_id, external_ref, title, cwd, status, first_seen_at, last_seen_at, updated_at)
			VALUES ('session-1', 'claude-code', 'ref-1', 'a session from before', '/code/openkin', 'idle', 1, 2, 3);
			INSERT INTO task_agent_sessions (id, task_id, agent_session_id, role, state, attached_at)
			VALUES ('link-1', 'task-1', 'session-1', 'host', 'attached', 1);
			PRAGMA user_version = 35;`)
		if !tableColumns(t, up, "agent_sessions")["device_id"] {
			t.Fatal("missing agent_sessions.device_id")
		}
		var title, dev string
		var links int
		if err := up.db.QueryRowContext(ctx, `SELECT title, device_id FROM agent_sessions WHERE id = 'session-1'`).Scan(&title, &dev); err != nil || title != "a session from before" || dev != "" {
			t.Fatalf("session = %q/%q, err=%v", title, dev, err)
		}
		if err := up.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM task_agent_sessions WHERE id = 'link-1'`).Scan(&links); err != nil || links != 1 {
			t.Fatalf("links = %d, err=%v", links, err)
		}
		if _, err := up.UpsertAgentSession(ctx, AgentSession{DeviceID: "studio", AgentID: "claude-code", ExternalRef: "ref-1", Title: "elsewhere"}); err != nil {
			t.Fatal(err)
		}
		if _, err := up.db.ExecContext(ctx, `INSERT INTO agent_sessions (id, device_id, agent_id, external_ref, first_seen_at, last_seen_at, updated_at) VALUES ('dup', 'studio', 'claude-code', 'ref-1', 1, 2, 3)`); err == nil {
			t.Fatal("duplicate machine+ref accepted")
		}
		// Idempotent rebuild check.
		for range 2 {
			if err := up.migrateAgentSessionIdentity(); err != nil {
				t.Fatal(err)
			}
		}
	})

	t.Run("repairs missing owner_user_id on task_tombstones", func(t *testing.T) {
		s, path := openTempStore(t)
		up := reopenAfterSQL(t, s, path, `
			DROP TABLE task_tombstones;
			CREATE TABLE task_tombstones (task_id TEXT PRIMARY KEY, hub_seq INTEGER NOT NULL, deleted_at INTEGER NOT NULL);
			CREATE INDEX idx_task_tombstones_hub_seq ON task_tombstones(hub_seq);`)
		for _, table := range []string{"tasks", "task_tombstones"} {
			if !tableColumns(t, up, table)["owner_user_id"] {
				t.Fatalf("%s missing owner_user_id", table)
			}
		}
		seedTask(t, up, "task-a", func(tk *Task) { tk.OwnerUserID, tk.Status = "user-a", "running" })
		if err := up.DeleteTask(ctx, "task-a"); err != nil {
			t.Fatal(err)
		}
		if m, err := up.ListTaskChangesSince(ctx, 0, 0, OwnedBy("user-a")); err != nil || len(m.Deleted) != 1 || m.Deleted[0] != "task-a" {
			t.Fatalf("member deletions = %+v, err=%v", m, err)
		}
		if o, err := up.ListTaskChangesSince(ctx, 0, 0, OwnedBy("user-b")); err != nil || len(o.Deleted) != 0 {
			t.Fatalf("other deletions = %+v, err=%v", o, err)
		}
	})
}
