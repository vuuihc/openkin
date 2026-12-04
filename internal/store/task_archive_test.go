package store

import (
	"context"
	"testing"
)

func archiveIDs(t *testing.T, s *Store, filter ArchivedFilter) []string {
	t.Helper()
	tasks, err := s.ListTasks(context.Background(), ListTasksOpts{Limit: 50, Scope: Unscoped(), Archived: filter})
	if err != nil {
		t.Fatal(err)
	}
	ids := make([]string, 0, len(tasks))
	for _, tk := range tasks {
		ids = append(ids, tk.ID)
	}
	return ids
}

func TestTaskArchiveUnarchiveAndCursor(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedTask(t, s, "01TASKA", func(tk *Task) { tk.Cwd = "/tmp/project" })
	seedTask(t, s, "01TASKB", func(tk *Task) { tk.Cwd = "/tmp/project" })
	seedTask(t, s, "01TASKC", func(tk *Task) { tk.Cwd = "/tmp/other" })

	before, _ := s.GetTask(ctx, "01TASKB")
	at := NowMilli()
	if err := s.UpdateTask(ctx, "01TASKB", TaskPatch{ArchivedAt: &at}); err != nil {
		t.Fatal(err)
	}
	if got := archiveIDs(t, s, ArchivedExclude); !sameIDs(got, []string{"01TASKA", "01TASKC"}) {
		t.Fatalf("live = %v", got)
	}
	if got := archiveIDs(t, s, ArchivedOnly); !sameIDs(got, []string{"01TASKB"}) {
		t.Fatalf("archived = %v", got)
	}
	if got := archiveIDs(t, s, ArchivedAny); !sameIDs(got, []string{"01TASKA", "01TASKB", "01TASKC"}) {
		t.Fatalf("any = %v", got)
	}
	after, _ := s.GetTask(ctx, "01TASKB")
	if after.ArchivedAt != at || before.HubSeq == nil || after.HubSeq == nil || *after.HubSeq <= *before.HubSeq {
		t.Fatalf("archived task = %+v (before hub_seq=%v)", after, before.HubSeq)
	}

	if err := s.UpdateTask(ctx, "01TASKB", TaskPatch{ArchivedAt: ptr(int64(0))}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.GetTask(ctx, "01TASKB"); got.ArchivedAt != 0 {
		t.Fatalf("unarchived ArchivedAt = %d", got.ArchivedAt)
	}
	if got := archiveIDs(t, s, ArchivedExclude); !sameIDs(got, []string{"01TASKA", "01TASKB", "01TASKC"}) {
		t.Fatalf("live after unarchive = %v", got)
	}
	if got := archiveIDs(t, s, ArchivedOnly); len(got) != 0 {
		t.Fatalf("archived after unarchive = %v", got)
	}
}

func TestArchiveMigrationAndRepairOnOpen(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name string
		sql  string
	}{
		{"v43 upgrade", `ALTER TABLE tasks DROP COLUMN archived_at; PRAGMA user_version = 43;`},
		{"current repair", `ALTER TABLE tasks DROP COLUMN archived_at;`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, path := openTempStore(t)
			seedTask(t, s, "01TASKA", func(tk *Task) { tk.Cwd = "/tmp/project" })
			up := reopenAfterSQL(t, s, path, tc.sql)
			if schemaVersionOf(t, up) != schemaVersion || !tableColumns(t, up, "tasks")["archived_at"] {
				t.Fatalf("archived_at not restored")
			}
			if task, err := up.GetTask(ctx, "01TASKA"); err != nil || task.Title != "01TASKA" || task.ArchivedAt != 0 {
				t.Fatalf("task = %+v, err=%v", task, err)
			}
			if got := archiveIDs(t, up, ArchivedExclude); !sameIDs(got, []string{"01TASKA"}) {
				t.Fatalf("live list = %v", got)
			}
		})
	}
}
