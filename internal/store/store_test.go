package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestOpenAndMigrate(t *testing.T) {
	s, path := openTempStore(t)
	if v := schemaVersionOf(t, s); v != schemaVersion {
		t.Fatalf("user_version = %d, want %d", v, schemaVersion)
	}
	for _, table := range []string{"tasks", "events", "approvals", "user_questions", "settings", "kin_messages", "usage_records", "pairing_sessions", "device_credentials"} {
		if !tableExists(t, s, table) {
			t.Fatalf("table %s missing", table)
		}
	}
	s2 := reopenAfterSQL(t, s, path, ``)
	tasks, err := s2.ListTasks(context.Background(), ListTasksOpts{Scope: Unscoped()})
	if err != nil || tasks == nil || len(tasks) != 0 {
		t.Fatalf("ListTasks = %#v, err=%v", tasks, err)
	}
}

func TestTaskAndEventCRUD(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	now := NowMilli()
	task := seedTask(t, s, "01TESTTASK01", func(tk *Task) {
		tk.Title, tk.Prompt, tk.Status, tk.Model, tk.CreatedAt = "hi", "hello", "queued", ptr("claude-opus-4-8"), now
	})
	if got, err := s.GetTask(ctx, task.ID); err != nil || got.Status != "queued" || got.Title != "hi" {
		t.Fatalf("get = %+v, err=%v", got, err)
	}
	if err := s.UpdateTask(ctx, task.ID, TaskPatch{Status: ptr("running"), StartedAt: ptr(now + 1), Model: ptr("claude-haiku-4-5")}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.GetTask(ctx, task.ID); got.Model == nil || *got.Model != "claude-haiku-4-5" {
		t.Fatalf("updated model = %v", got.Model)
	}
	if err := s.UpdateTask(ctx, task.ID, TaskPatch{ClearModel: true}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.GetTask(ctx, task.ID); got.Model != nil {
		t.Fatalf("cleared model = %v", got.Model)
	}

	e1, err := s.AppendEvent(ctx, task.ID, "message", []byte(`{"text":"a"}`))
	if err != nil || e1.Seq != 1 {
		t.Fatalf("e1 = %+v, err=%v", e1, err)
	}
	e2, err := s.AppendEvent(ctx, task.ID, "result", []byte(`{}`))
	if err != nil || e2.Seq != 2 {
		t.Fatalf("e2 = %+v, err=%v", e2, err)
	}
	if evs, err := s.ListEvents(ctx, task.ID, 0); err != nil || len(evs) != 2 {
		t.Fatalf("events = %+v, err=%v", evs, err)
	}
	if evs, err := s.ListEvents(ctx, task.ID, 1); err != nil || len(evs) != 1 || evs[0].Seq != 2 {
		t.Fatalf("since_seq=1 = %+v, err=%v", evs, err)
	}
	if ids, err := s.FailOrphaned(ctx); err != nil || len(ids) != 1 || ids[0] != task.ID {
		t.Fatalf("orphans = %v, err=%v", ids, err)
	}
	if got, _ := s.GetTask(ctx, task.ID); got.Status != "failed" {
		t.Fatalf("status = %s", got.Status)
	}
}

func TestDeleteTaskCascadesChildrenAndDetachesArtifacts(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	now := NowMilli()
	task := seedTask(t, s, "01DELTASK01")

	if _, err := s.AppendEvent(ctx, task.ID, "message", []byte(`{"text":"a"}`)); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertApproval(ctx, Approval{
		ID: "01DELAPPR01", TaskID: task.ID, Kind: "bash", Payload: json.RawMessage(`{"command":"ls"}`), Decision: "pending", CreatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.ReplaceKinMessages(ctx, task.ID, []KinMessage{{Role: "user", Content: "hi"}}); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertUsageRecord(ctx, UsageRecord{
		TaskID: task.ID, EventSeq: 1, OccurredAt: now, Agent: "claude-code",
		InputTokens: ptr(1), OutputTokens: ptr(2), CostUSD: ptr(0.01),
		CostSource: CostSourcePriceTable, CacheStatus: CacheStatusUnknown, InputSemantics: InputSemanticsUncachedOnly,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.PutCheckpoint(ctx, TaskCheckpoint{TaskID: task.ID, EventSeq: 1, HeadOID: "abc", TreeOID: "def", CreatedAt: now}); err != nil {
		t.Fatal(err)
	}
	art := Artifact{
		ID: "01DELART01", Title: "note", Kind: "markdown", RelPath: "note.md", Size: 3,
		Status: ArtifactSaved, SourceTaskID: &task.ID, CreatedAt: now, UpdatedAt: now,
	}
	if err := s.InsertArtifact(ctx, art); err != nil {
		t.Fatal(err)
	}
	if err := s.RecordPRObservation(ctx, PRObservation{
		Repo: "github.com/owner/repo", HeadBranch: "kin/task/1/g1", TaskID: task.ID, Number: ptr(7), State: "open",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.DeleteTask(ctx, task.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetTask(ctx, task.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetTask after delete = %v", err)
	}
	if evs, err := s.ListEvents(ctx, task.ID, 0); err != nil || len(evs) != 0 {
		t.Fatalf("events left = %d, err=%v", len(evs), err)
	}
	if gotArt, err := s.GetArtifact(ctx, art.ID); err != nil || gotArt.SourceTaskID != nil {
		t.Fatalf("artifact after delete = %+v, err=%v", gotArt, err)
	}
	if watching, err := s.ListOpenPRObservations(ctx, 10); err != nil || len(watching) != 0 {
		t.Fatalf("pr watch set after delete = %+v, err=%v", watching, err)
	}
	if err := s.DeleteTask(ctx, task.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second DeleteTask = %v", err)
	}
}

func TestListTasksSummaryQueryPagingAndActivity(t *testing.T) {
	ctx := context.Background()

	t.Run("summary projection leaves full reads intact", func(t *testing.T) {
		s := openTestStore(t)
		task := seedTask(t, s, "01SUMMARY01", func(tk *Task) {
			tk.Title, tk.Agent, tk.Cwd, tk.Prompt = "Read a bounded record", "kin", "/work/alpha", "durable original"
			tk.WorkspaceMode, tk.RoutineID, tk.RoutineTLDR = "isolated", "r-summary", "Visible summary"
		})
		summary, err := s.ListTasks(ctx, ListTasksOpts{Summary: true, RoutineID: task.RoutineID, Scope: Unscoped()})
		if err != nil || len(summary) != 1 {
			t.Fatalf("summary = %+v, err=%v", summary, err)
		}
		if g := summary[0]; g.ID != task.ID || g.Title != task.Title || g.RoutineTLDR != task.RoutineTLDR ||
			g.Prompt != "" || g.Cwd != task.Cwd || g.Agent != task.Agent || g.WorkspaceMode != "shared" || string(g.Dispatch) != "" {
			t.Fatalf("summary = %+v", g)
		}
		if full, err := s.GetTask(ctx, task.ID); err != nil || full.Prompt != task.Prompt || full.WorkspaceMode != task.WorkspaceMode {
			t.Fatalf("detail = %+v, err=%v", full, err)
		}
		if plain, err := s.ListTasks(ctx, ListTasksOpts{RoutineID: task.RoutineID, Scope: Unscoped()}); err != nil || len(plain) != 1 || plain[0].Prompt != task.Prompt {
			t.Fatalf("plain list = %+v, err=%v", plain, err)
		}
	})

	t.Run("query matching", func(t *testing.T) {
		s := openTestStore(t)
		now := NowMilli()
		seedTask(t, s, "t1", func(tk *Task) {
			tk.Title, tk.Agent, tk.Cwd, tk.CreatedAt = "Fix sidebar limit", "kin", "/Users/me/kin", now
		})
		seedTask(t, s, "t2", func(tk *Task) {
			tk.Title, tk.Agent, tk.Cwd, tk.CreatedAt = "Write docs", "codex", "/Users/me/other", now+1
		})
		seedTask(t, s, "t3", func(tk *Task) { tk.Title, tk.Agent, tk.Cwd, tk.CreatedAt = "Unrelated", "claude", "/tmp/demo", now+2 })
		seedTask(t, s, "t4", func(tk *Task) { tk.Title, tk.Agent, tk.Cwd, tk.CreatedAt = "100% done", "kin", "/x", now+3 })

		for _, tc := range []struct {
			q    string
			want []string
		}{
			{"sidebar", []string{"t1"}},
			{"/Users/me/kin", []string{"t1"}},
			{"codex", []string{"t2"}},
			{"SIDEBAR", []string{"t1"}},
			{"100%", []string{"t4"}},
			{"", []string{"t1", "t2", "t3", "t4"}},
		} {
			rows, err := s.ListTasks(ctx, ListTasksOpts{Scope: Unscoped(), Query: tc.q, Limit: 50})
			if err != nil {
				t.Fatalf("query %q: %v", tc.q, err)
			}
			var got []string
			for _, r := range rows {
				got = append(got, r.ID)
			}
			if !sameIDs(got, tc.want) {
				t.Fatalf("query %q = %v, want %v", tc.q, got, tc.want)
			}
		}
	})

	t.Run("status paging", func(t *testing.T) {
		s := openTestStore(t)
		now := NowMilli()
		var want []string
		for i := range 7 {
			id := fmt.Sprintf("01PAGE%02d", i)
			status := "succeeded"
			if i%2 == 1 {
				status = "failed"
				want = append([]string{id}, want...)
			}
			seedTask(t, s, id, func(tk *Task) { tk.Status, tk.CreatedAt = status, now+int64(i) })
		}
		var got []string
		before := ""
		for range 4 {
			rows, err := s.ListTasks(ctx, ListTasksOpts{Scope: Unscoped(), Status: "failed", Limit: 2, Before: before})
			if err != nil {
				t.Fatal(err)
			}
			if len(rows) == 0 {
				break
			}
			for _, row := range rows {
				if row.Status != "failed" {
					t.Fatalf("unexpected status %q", row.Status)
				}
				got = append(got, row.ID)
			}
			before = rows[len(rows)-1].ID
		}
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("paged ids = %v, want %v", got, want)
		}
	})

	t.Run("activity order", func(t *testing.T) {
		s := openTestStore(t)
		for i := range 60 {
			seedTask(t, s, fmt.Sprintf("z-task-%02d", i), func(tk *Task) { tk.CreatedAt = int64(1_000 + i) })
		}
		seedTask(t, s, "a-old-resumed", func(tk *Task) {
			tk.Status, tk.CreatedAt, tk.StartedAt = "running", 1, ptr(int64(9_000))
		})
		got, err := s.ListTasks(ctx, ListTasksOpts{Scope: Unscoped(), Limit: 10, OrderByActivity: true})
		if err != nil || len(got) != 10 || got[0].ID != "a-old-resumed" {
			t.Fatalf("activity order = %+v, err=%v", got, err)
		}
	})
}

func TestSecondProcessWaitsForTheWriteLock(t *testing.T) {
	ctx := context.Background()
	daemon, path := openTempStore(t)
	cli := reopenTestStore(t, path)

	if _, err := daemon.DB().ExecContext(ctx, `CREATE TABLE lock_probe (id INTEGER PRIMARY KEY)`); err != nil {
		t.Fatal(err)
	}
	tx, err := daemon.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO lock_probe (id) VALUES (1)`); err != nil {
		t.Fatal(err)
	}

	done := make(chan error, 1)
	go func() {
		_, err := cli.DB().ExecContext(ctx, `INSERT INTO lock_probe (id) VALUES (2)`)
		done <- err
	}()

	time.Sleep(100 * time.Millisecond)
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("second writer failed instead of waiting: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("second writer timed out")
	}

	var n int
	if err := cli.DB().QueryRowContext(ctx, `SELECT COUNT(*) FROM lock_probe`).Scan(&n); err != nil || n != 2 {
		t.Fatalf("rows = %d, err=%v", n, err)
	}
}
