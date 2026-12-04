package store

import (
	"context"
	"testing"
)

func TestUsersRoleRepairOnOpen(t *testing.T) {
	ctx := context.Background()

	seedUser := func(t *testing.T, s *Store, id, email, role string, ts int64) {
		t.Helper()
		if err := s.CreateUserWithIdentity(ctx,
			User{ID: id, Email: email, Role: role, CreatedAt: ts},
			UserIdentity{ID: "id-" + id, UserID: id, Provider: ProviderPassword, Subject: email, SecretHash: "hash", CreatedAt: ts},
		); err != nil {
			t.Fatal(err)
		}
	}

	t.Run("single claimer keeps owner", func(t *testing.T) {
		s, path := openTempStore(t)
		seedUser(t, s, "user-claimer", "owner@example.com", RoleOwner, 1)
		up := reopenAfterSQL(t, s, path, `ALTER TABLE users DROP COLUMN role`)
		user, _, err := up.UserByIdentity(ctx, ProviderPassword, "owner@example.com")
		if err != nil || user.Role != RoleOwner {
			t.Fatalf("user = %+v, err=%v", user, err)
		}
		if users, err := up.ListUsers(ctx); err != nil || len(users) != 1 || users[0].ID != "user-claimer" || users[0].Role != RoleOwner {
			t.Fatalf("users = %+v, err=%v", users, err)
		}
	})

	t.Run("empty table gets no owner", func(t *testing.T) {
		s, path := openTempStore(t)
		up := reopenAfterSQL(t, s, path, `ALTER TABLE users DROP COLUMN role`)
		if users, err := up.ListUsers(ctx); err != nil || len(users) != 0 {
			t.Fatalf("users = %+v, err=%v", users, err)
		}
		if n, err := up.CountUsers(ctx); err != nil || n != 0 {
			t.Fatalf("CountUsers = %d, err=%v", n, err)
		}
	})

	t.Run("existing member left alone", func(t *testing.T) {
		s, path := openTempStore(t)
		seedUser(t, s, "user-member", "member@example.com", RoleMember, 1)
		up := reopenAfterSQL(t, s, path, ``)
		if user, _, err := up.UserByIdentity(ctx, ProviderPassword, "member@example.com"); err != nil || user.Role != RoleMember {
			t.Fatalf("user = %+v, err=%v", user, err)
		}
	})

	t.Run("earliest of two claimants becomes owner", func(t *testing.T) {
		s, path := openTempStore(t)
		seedUser(t, s, "user-a", "user-a@example.com", RoleMember, 1)
		seedUser(t, s, "user-b", "user-b@example.com", RoleMember, 2)
		up := reopenAfterSQL(t, s, path, `ALTER TABLE users DROP COLUMN role`)
		users, err := up.ListUsers(ctx)
		if err != nil || len(users) != 2 {
			t.Fatalf("users = %+v, err=%v", users, err)
		}
		want := map[string]string{"user-a": RoleOwner, "user-b": RoleMember}
		for _, u := range users {
			if u.Role != want[u.ID] {
				t.Fatalf("user %s role = %q, want %q", u.ID, u.Role, want[u.ID])
			}
		}
	})
}

func TestMissingColumnsRepairedOnOpen(t *testing.T) {
	ctx := context.Background()

	t.Run("queue table missing user_seq", func(t *testing.T) {
		s, path := openTempStore(t)
		seedTask(t, s, "task-old", func(tk *Task) { tk.Status = "running" })
		up := reopenAfterSQL(t, s, path, `
			DROP TABLE task_pending_prompts;
			CREATE TABLE task_pending_prompts (
			  id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
			  prompt TEXT NOT NULL, agent TEXT NOT NULL DEFAULT '', model TEXT, permission_mode TEXT, queued_at INTEGER NOT NULL
			);
			CREATE INDEX idx_task_pending_prompts_queue ON task_pending_prompts(task_id, id);
			PRAGMA user_version = 39;
			INSERT INTO task_pending_prompts (task_id, prompt, queued_at) VALUES ('task-old', 'queued by older build', 1);`)
		if !tableColumns(t, up, "task_pending_prompts")["user_seq"] {
			t.Fatal("user_seq missing")
		}
		if got, err := up.ListPendingPrompts(ctx, "task-old"); err != nil || len(got) != 1 || got[0].Prompt != "queued by older build" || got[0].UserSeq != 0 {
			t.Fatalf("queue = %+v, err=%v", got, err)
		}
		if app, err := up.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-old", Prompt: "after repair", UserSeq: 42}); err != nil || app.UserSeq != 42 {
			t.Fatalf("appended = %+v, err=%v", app, err)
		}
	})

	t.Run("device_agents missing console columns", func(t *testing.T) {
		s, path := openTempStore(t)
		agent := DeviceAgent{
			DeviceID: "device-1", AgentID: "claude-code", Name: "Claude Code", Kind: "native",
			Family: "claude", Transport: "native", Installed: true, Available: true,
			PermissionModes: []string{"default", "accept_edits"},
		}
		if err := s.RecordDeviceHello(ctx, "device-1", Device{Label: "laptop"}, []DeviceAgent{agent}, 1000); err != nil {
			t.Fatal(err)
		}
		up := reopenAfterSQL(t, s, path, `
			ALTER TABLE device_agents DROP COLUMN name;
			ALTER TABLE device_agents DROP COLUMN kind;
			ALTER TABLE device_agents DROP COLUMN family;
			ALTER TABLE device_agents DROP COLUMN transport;
			ALTER TABLE device_agents DROP COLUMN permission_modes;`)
		agents, err := up.ListDeviceAgents(ctx, "device-1")
		if err != nil || len(agents) != 1 || agents[0].AgentID != "claude-code" || !agents[0].Available ||
			agents[0].Name != "" || agents[0].Family != "" || len(agents[0].PermissionModes) != 0 {
			t.Fatalf("repaired agents = %+v, err=%v", agents, err)
		}
		if err := up.RecordDeviceHello(ctx, "device-1", Device{Label: "laptop"}, []DeviceAgent{agent}, 2000); err != nil {
			t.Fatal(err)
		}
		if agents, err := up.ListDeviceAgents(ctx, "device-1"); err != nil || len(agents) != 1 ||
			agents[0].Family != "claude" || len(agents[0].PermissionModes) != 2 || agents[0].PermissionModes[1] != "accept_edits" {
			t.Fatalf("agents after next hello = %+v, err=%v", agents, err)
		}
	})

	t.Run("v49 pr_observations missing reviews", func(t *testing.T) {
		s, path := openTempStore(t)
		if err := s.RecordPRObservation(ctx, PRObservation{
			Repo: testPRRepo, HeadBranch: testPRBranch, TaskID: testPRTask, Number: ptr(42), State: "open", Title: "Add the thing",
		}); err != nil {
			t.Fatal(err)
		}
		up := reopenAfterSQL(t, s, path, `ALTER TABLE pr_observations DROP COLUMN reviews; PRAGMA user_version = 49;`)
		if !tableColumns(t, up, "pr_observations")["reviews"] {
			t.Fatal("reviews column missing")
		}
		if got, ok, err := up.GetPRObservation(ctx, testPRRepo, testPRBranch); err != nil || !ok ||
			got.Title != "Add the thing" || *got.Number != 42 || got.Reviews != "" {
			t.Fatalf("pr observation = %+v, ok=%v, err=%v", got, ok, err)
		}
	})
}
