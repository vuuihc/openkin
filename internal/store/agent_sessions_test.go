package store

import (
	"context"
	"strings"
	"testing"
)

func TestAgentSessionCRUDCrossProviderAndMachineIdentity(t *testing.T) {
	ctx := context.Background()

	t.Run("round trip binding detach and persistence", func(t *testing.T) {
		st, path := openTempStore(t)
		task := seedTask(t, st, "task-session-binding", func(tk *Task) { tk.Agent, tk.Cwd = "kin", "/tmp/project" })

		row, err := st.UpsertAgentSession(ctx, AgentSession{
			AgentID: "codex", ExternalRef: "codex-1", SourceURI: "file:///tmp/codex-1.jsonl",
			Title: "hello", Cwd: "/tmp/project", Status: "idle",
			Capabilities: []string{"session_history_read"}, Metadata: map[string]string{"format": "codex"},
			SourceCursor: "rev-1", ContentDigest: "digest-1",
		})
		if err != nil || row.ID == "" || row.SourceURI == "" || row.Metadata["format"] != "codex" {
			t.Fatalf("upsert = %+v, err=%v", row, err)
		}
		updated, err := st.UpsertAgentSession(ctx, AgentSession{
			AgentID: "codex", ExternalRef: "codex-1", Title: "renamed", Cwd: "/tmp/project", Status: "active", SourceCursor: "rev-2",
		})
		if err != nil || updated.ID != row.ID || updated.Title != "renamed" || updated.Status != "active" {
			t.Fatalf("update = %+v, err=%v", updated, err)
		}
		binding, err := st.InsertTaskAgentSession(ctx, TaskAgentSession{TaskID: task.ID, AgentSessionID: row.ID})
		if err != nil || binding.State != "attached" || binding.Role != "host" {
			t.Fatalf("binding = %+v, err=%v", binding, err)
		}
		if rows, err := st.ListAgentSessions(ctx, AgentSessionListOpts{Linked: ptr(true), Limit: 10}); err != nil || len(rows) != 1 || !rows[0].Linked || rows[0].ID != row.ID {
			t.Fatalf("linked = %+v, err=%v", rows, err)
		}
		if bindings, err := st.ListTaskAgentSessions(ctx, task.ID); err != nil || len(bindings) != 1 || bindings[0].AgentSession == nil {
			t.Fatalf("bindings = %+v, err=%v", bindings, err)
		}
		if _, err := st.InsertTaskAgentSession(ctx, TaskAgentSession{ID: "dup", TaskID: task.ID, AgentSessionID: row.ID}); err == nil || !strings.Contains(err.Error(), "UNIQUE") {
			t.Fatalf("duplicate binding err = %v", err)
		}
		if err := st.DetachTaskAgentSessions(ctx, task.ID, "handoff"); err != nil {
			t.Fatal(err)
		}
		reopened := reopenAfterSQL(t, st, path, ``)
		if got, err := reopened.GetAgentSession(ctx, "", "codex", "codex-1"); err != nil || got.ID != row.ID || got.Linked {
			t.Fatalf("reopened = %+v, err=%v", got, err)
		}
	})

	t.Run("cross-provider handoff namespaces metadata", func(t *testing.T) {
		st := openTestStore(t)
		task := seedTask(t, st, "task-cross-provider", func(tk *Task) { tk.Cwd, tk.Status = "/tmp/project", "running" })
		claude, err := st.UpsertAgentSession(ctx, AgentSession{AgentID: "claude-code", ExternalRef: "shared-ref", SourceURI: "file:///tmp/c.jsonl", Cwd: task.Cwd})
		if err != nil {
			t.Fatal(err)
		}
		droid, err := st.UpsertAgentSession(ctx, AgentSession{AgentID: "droid", ExternalRef: "shared-ref", SourceURI: "file:///tmp/d.jsonl", Cwd: task.Cwd})
		if err != nil || claude.ID == droid.ID {
			t.Fatalf("provider namespace collapsed: %+v vs %+v, err=%v", claude, droid, err)
		}
		first, err := st.InsertTaskAgentSession(ctx, TaskAgentSession{TaskID: task.ID, AgentSessionID: claude.ID})
		if err != nil {
			t.Fatal(err)
		}
		if err := st.DetachTaskAgentSessions(ctx, task.ID, "handoff to droid"); err != nil {
			t.Fatal(err)
		}
		second, err := st.InsertTaskAgentSession(ctx, TaskAgentSession{TaskID: task.ID, AgentSessionID: droid.ID})
		if err != nil {
			t.Fatal(err)
		}
		bindings, err := st.ListTaskAgentSessions(ctx, task.ID)
		if err != nil || len(bindings) != 2 || bindings[0].AgentSession == nil || bindings[0].AgentSession.ContentDigest != "" ||
			bindings[1].AgentSession == nil || bindings[1].AgentSession.ContentDigest != "" ||
			!sameIDs([]string{bindings[0].ID, bindings[1].ID}, []string{first.ID, second.ID}) {
			t.Fatalf("handoff bindings = %+v, err=%v", bindings, err)
		}
	})

	t.Run("machine identity isolation and adoption", func(t *testing.T) {
		st := openTestStore(t)
		laptop, err := st.UpsertAgentSession(ctx, AgentSession{DeviceID: "laptop", AgentID: "claude-code", ExternalRef: "session-1", Title: "on laptop", Cwd: "/code/openkin"})
		if err != nil {
			t.Fatal(err)
		}
		studio, err := st.UpsertAgentSession(ctx, AgentSession{DeviceID: "studio", AgentID: "claude-code", ExternalRef: "session-1", Title: "on studio", Cwd: "/srv/openkin"})
		if err != nil || laptop.ID == studio.ID {
			t.Fatalf("machines collapsed: %+v vs %+v, err=%v", laptop, studio, err)
		}
		if again, err := st.UpsertAgentSession(ctx, AgentSession{DeviceID: "laptop", AgentID: "claude-code", ExternalRef: "session-1", Title: "renamed"}); err != nil || again.ID != laptop.ID || again.Title != "renamed" {
			t.Fatalf("re-report = %+v, err=%v", again, err)
		}
		if untouched, err := st.GetAgentSession(ctx, "studio", "claude-code", "session-1"); err != nil || untouched.Title != "on studio" {
			t.Fatalf("studio overwritten: %+v, err=%v", untouched, err)
		}
		if _, err := st.GetAgentSession(ctx, "nas", "claude-code", "session-1"); err == nil {
			t.Fatal("ref resolved on unknown machine")
		}
		if rows, err := st.ListAgentSessions(ctx, AgentSessionListOpts{}); err != nil || len(rows) != 2 {
			t.Fatalf("listed = %+v, err=%v", rows, err)
		}

		// AdoptUnownedAgentSessions claims empty DeviceID without touching remote ones.
		if _, err := st.UpsertAgentSession(ctx, AgentSession{AgentID: "codex", ExternalRef: "old"}); err != nil {
			t.Fatal(err)
		}
		for _, dev := range []string{"laptop", "laptop", "  "} {
			if err := st.AdoptUnownedAgentSessions(ctx, dev); err != nil {
				t.Fatal(err)
			}
		}
		if adopted, err := st.GetAgentSession(ctx, "laptop", "codex", "old"); err != nil || adopted.DeviceID != "laptop" {
			t.Fatalf("adopted = %+v, err=%v", adopted, err)
		}
		if other, err := st.GetAgentSession(ctx, "studio", "claude-code", "session-1"); err != nil || other.DeviceID != "studio" {
			t.Fatalf("remote rewritten = %+v, err=%v", other, err)
		}
	})
}

func TestNormalizeAutoImportMode(t *testing.T) {
	for _, tc := range []struct {
		input, want string
		ok          bool
	}{
		{"", AutoImportPrompt, true},
		{" ENABLED ", AutoImportEnabled, true},
		{AutoImportDisabled, AutoImportDisabled, true},
		{"always", "", false},
	} {
		got, err := NormalizeAutoImportMode(tc.input)
		if (err == nil) != tc.ok || (tc.ok && got != tc.want) {
			t.Fatalf("input=%q got=(%q,%v) want=(%q,ok=%v)", tc.input, got, err, tc.want, tc.ok)
		}
	}
}

func TestAgentSessionMigrationFrom31PreservesTasks(t *testing.T) {
	st, path := openTempStore(t)
	task := seedTask(t, st, "task-before-session-migration", func(tk *Task) { tk.Title, tk.Agent = "preserve me", "codex" })
	reopened := reopenAfterSQL(t, st, path, `DROP TABLE task_agent_sessions; DROP TABLE agent_sessions; PRAGMA user_version = 31;`)
	if got, err := reopened.GetTask(context.Background(), task.ID); err != nil || got.Title != task.Title {
		t.Fatalf("task after migration = %+v, err=%v", got, err)
	}
	for _, table := range []string{"agent_sessions", "task_agent_sessions"} {
		if !tableExists(t, reopened, table) {
			t.Fatalf("table %s missing after migration", table)
		}
	}
}
