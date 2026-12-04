package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
)

func TestPendingPromptQueueOrderPopAndIsolation(t *testing.T) {
	ctx := context.Background()

	t.Run("fifo order drain null vs empty and isolation", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "task-a", func(tk *Task) { tk.Status = "running" })
		seedTask(t, s, "task-b", func(tk *Task) { tk.Status = "running" })

		for _, text := range []string{"first", "second", "third"} {
			if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{
				TaskID: "task-a", Prompt: text, Agent: "claude-code", Model: ptr("opus-4"),
			}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-b", Prompt: "for b"}); err != nil {
			t.Fatal(err)
		}

		got, err := s.ListPendingPrompts(ctx, "task-a")
		if err != nil || len(got) != 3 || got[0].Prompt != "first" || got[1].Prompt != "second" || got[2].Prompt != "third" ||
			got[0].Agent != "claude-code" || got[0].Model == nil || *got[0].Model != "opus-4" || got[0].QueuedAt <= 0 {
			t.Fatalf("list = %+v, err=%v", got, err)
		}

		for _, want := range []string{"first", "second", "third"} {
			p, ok, err := s.PopPendingPrompt(ctx, "task-a")
			if err != nil || !ok || p.Prompt != want {
				t.Fatalf("pop = (%+v, %v, %v), want %q", p, ok, err, want)
			}
		}
		if _, ok, err := s.PopPendingPrompt(ctx, "task-a"); err != nil || ok {
			t.Fatalf("pop empty = (ok=%v, err=%v)", ok, err)
		}

		// Other task untouched; explicit empty pointer distinct from nil.
		if left, err := s.ListPendingPrompts(ctx, "task-b"); err != nil || len(left) != 1 || left[0].Prompt != "for b" {
			t.Fatalf("task-b queue = %+v, err=%v", left, err)
		}
		if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-a", Prompt: "nil"}); err != nil {
			t.Fatal(err)
		}
		if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-a", Prompt: "empty", Model: ptr(""), PermissionMode: ptr("")}); err != nil {
			t.Fatal(err)
		}
		nullCheck, err := s.ListPendingPrompts(ctx, "task-a")
		if err != nil || nullCheck[0].Model != nil || nullCheck[0].PermissionMode != nil ||
			nullCheck[1].Model == nil || *nullCheck[1].Model != "" ||
			nullCheck[1].PermissionMode == nil || *nullCheck[1].PermissionMode != "" {
			t.Fatalf("nil vs empty pointers = %+v, err=%v", nullCheck, err)
		}

		// DeleteTask cascades and TasksWithPendingPrompts tracks active queues.
		if gotIDs, err := s.TasksWithPendingPrompts(ctx); err != nil || !sameIDs(gotIDs, []string{"task-a", "task-b"}) {
			t.Fatalf("TasksWithPendingPrompts = %v, err=%v", gotIDs, err)
		}
		if err := s.DeleteTask(ctx, "task-a"); err != nil {
			t.Fatal(err)
		}
		if left, err := s.ListPendingPrompts(ctx, "task-a"); err != nil || len(left) != 0 {
			t.Fatalf("deleted task queue survived: %+v, err=%v", left, err)
		}
		if gotIDs, err := s.TasksWithPendingPrompts(ctx); err != nil || !sameIDs(gotIDs, []string{"task-b"}) {
			t.Fatalf("TasksWithPendingPrompts after delete = %v, err=%v", gotIDs, err)
		}
	})

	t.Run("reorder persists and pops", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "task-order", func(tk *Task) { tk.Status = "running" })
		var rows []PendingPrompt
		for _, text := range []string{"first", "second", "third"} {
			p, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-order", Prompt: text})
			if err != nil {
				t.Fatal(err)
			}
			rows = append(rows, p)
		}
		reordered, err := s.SetPendingPromptOrder(ctx, "task-order", []int64{rows[2].ID, rows[0].ID, rows[1].ID})
		if err != nil || len(reordered) != 3 {
			t.Fatalf("reorder = %+v, err=%v", reordered, err)
		}
		for i, want := range []string{"third", "first", "second"} {
			if reordered[i].Prompt != want || reordered[i].Position != int64(i+1) {
				t.Fatalf("reordered[%d] = %+v, want (%q, %d)", i, reordered[i], want, i+1)
			}
		}
		fourth, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-order", Prompt: "fourth"})
		if err != nil || fourth.Position != 4 {
			t.Fatalf("appended tail = %+v, err=%v", fourth, err)
		}
		for _, want := range []string{"third", "first"} {
			if p, ok, err := s.PopPendingPrompt(ctx, "task-order"); err != nil || !ok || p.Prompt != want {
				t.Fatalf("pop = (%+v, %v, %v), want %q", p, ok, err, want)
			}
		}
		rest, err := s.ListPendingPrompts(ctx, "task-order")
		if err != nil || len(rest) != 2 || rest[0].Prompt != "second" || rest[0].Position != 3 ||
			rest[1].Prompt != "fourth" || rest[1].Position != 4 {
			t.Fatalf("rest = %+v, err=%v", rest, err)
		}
	})

	t.Run("validation and unknown task constraint", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "task-blank", func(tk *Task) { tk.Status = "running" })
		for _, p := range []PendingPrompt{
			{TaskID: "task-blank", Prompt: "   "},
			{Prompt: "no task"},
		} {
			if _, err := s.AppendPendingPrompt(ctx, p); err == nil {
				t.Fatalf("invalid prompt %+v accepted", p)
			}
		}
		if report, err := s.DiscardPendingPrompts(ctx, "task-blank"); err != nil || report != nil {
			t.Fatalf("discard after rejected inserts = (%+v, %v)", report, err)
		}
		if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "nobody", Prompt: "hello"}); err == nil || errors.Is(err, ErrNotFound) {
			t.Fatalf("unknown task error = %v, want FK failure", err)
		}
	})
}

func TestPendingPromptDiscardAndWithdraw(t *testing.T) {
	ctx := context.Background()

	t.Run("discard report and rollback on failure", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "task-clear", func(tk *Task) { tk.Status = "running" })
		for _, text := range []string{"a", "b"} {
			if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-clear", Prompt: text}); err != nil {
				t.Fatal(err)
			}
		}
		report, err := s.DiscardPendingPrompts(ctx, "task-clear")
		if err != nil || report == nil || report.Seq != 1 || report.Type != "error" {
			t.Fatalf("discard = %+v, err=%v", report, err)
		}
		var payload struct {
			Count int `json:"count"`
		}
		if err := json.Unmarshal(report.Payload, &payload); err != nil || payload.Count != 2 {
			t.Fatalf("discard payload = %s, err=%v", report.Payload, err)
		}
		if second, err := s.DiscardPendingPrompts(ctx, "task-clear"); err != nil || second != nil {
			t.Fatalf("second discard = (%+v, %v)", second, err)
		}

		seedTask(t, s, "task-keep", func(tk *Task) { tk.Status = "running" })
		if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-keep", Prompt: "still mine"}); err != nil {
			t.Fatal(err)
		}
		failErrorEventWrites(t, s)
		if report, err := s.DiscardPendingPrompts(ctx, "task-keep"); err == nil {
			t.Fatalf("discard succeeded despite trigger failure: %+v", report)
		}
		if left, err := s.ListPendingPrompts(ctx, "task-keep"); err != nil || len(left) != 1 {
			t.Fatalf("queue after rolled-back discard = %+v, err=%v", left, err)
		}
		if events, err := s.ListEvents(ctx, "task-keep", 0); err != nil || len(events) != 0 {
			t.Fatalf("events after rolled-back discard = %+v, err=%v", events, err)
		}
	})

	t.Run("withdraw scope note and idempotency", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "task-w", func(tk *Task) { tk.Status = "running" })
		seedTask(t, s, "task-other", func(tk *Task) { tk.Status = "running" })
		mine, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-w", Prompt: "the typo I regret"})
		if err != nil {
			t.Fatal(err)
		}
		other, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-other", Prompt: "not this one"})
		if err != nil {
			t.Fatal(err)
		}

		if note, removed, err := s.WithdrawPendingPrompt(ctx, "task-w", other.ID); err != nil || removed || note != nil {
			t.Fatalf("cross-task withdraw = (%+v, %v, %v)", note, removed, err)
		}
		note, removed, err := s.WithdrawPendingPrompt(ctx, "task-w", mine.ID)
		if err != nil || !removed || note == nil || note.Type != "notice" || strings.Contains(string(note.Payload), "the typo I regret") {
			t.Fatalf("withdraw = (%+v, %v, %v)", note, removed, err)
		}
		if left, _ := s.ListPendingPrompts(ctx, "task-w"); len(left) != 0 {
			t.Fatalf("task-w queue = %+v", left)
		}
		if left, _ := s.ListPendingPrompts(ctx, "task-other"); len(left) != 1 {
			t.Fatalf("task-other queue = %+v", left)
		}
		if note, removed, err := s.WithdrawPendingPrompt(ctx, "task-w", mine.ID); err != nil || removed || note != nil {
			t.Fatalf("second withdraw = (%+v, %v, %v)", note, removed, err)
		}
		if events, _ := s.ListEvents(ctx, "task-w", 0); len(events) != 1 {
			t.Fatalf("events = %+v", events)
		}
	})
}

func queueTableShape(t *testing.T, s *Store) []string {
	t.Helper()
	rows, err := s.db.Query(`SELECT name, type, "notnull", COALESCE(dflt_value, ''), pk FROM pragma_table_info('task_pending_prompts') ORDER BY cid`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var name, typ, dflt string
		var notNull, pk int
		if err := rows.Scan(&name, &typ, &notNull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		out = append(out, fmt.Sprintf("%s|%s|%d|%s|%d", name, typ, notNull, dflt, pk))
	}
	return out
}

func TestPendingPromptPersistenceAndMigrations(t *testing.T) {
	ctx := context.Background()

	t.Run("restart persistence", func(t *testing.T) {
		s, path := openTempStore(t)
		seedTask(t, s, "task-restart", func(tk *Task) { tk.Status = "running" })
		if _, err := s.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-restart", Prompt: "still here?"}); err != nil {
			t.Fatal(err)
		}
		reopened := reopenAfterSQL(t, s, path, ``)
		if p, ok, err := reopened.PopPendingPrompt(ctx, "task-restart"); err != nil || !ok || p.Prompt != "still here?" {
			t.Fatalf("after restart = (%+v, %v, %v)", p, ok, err)
		}
	})

	t.Run("v38 upgrade adds table", func(t *testing.T) {
		s, path := openTempStore(t)
		seedTask(t, s, "task-before")
		up := reopenAfterSQL(t, s, path, `DROP TABLE task_pending_prompts; PRAGMA user_version = 38;`)
		if schemaVersionOf(t, up) != schemaVersion {
			t.Fatalf("version = %d", schemaVersionOf(t, up))
		}
		if _, err := up.GetTask(ctx, "task-before"); err != nil {
			t.Fatal(err)
		}
		if _, err := up.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-before", Prompt: "after upgrade"}); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("v49 migration 050 preserves order and table shape", func(t *testing.T) {
		s, path := openTempStore(t)
		seedTask(t, s, "task-v49")
		up := reopenAfterSQL(t, s, path, `
			DROP TABLE task_pending_prompts;
			CREATE TABLE task_pending_prompts (
			  id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
			  prompt TEXT NOT NULL, agent TEXT NOT NULL DEFAULT '', model TEXT, permission_mode TEXT,
			  user_seq INTEGER NOT NULL DEFAULT 0, queued_at INTEGER NOT NULL
			);
			CREATE INDEX idx_task_pending_prompts_queue ON task_pending_prompts(task_id, id);
			INSERT INTO task_pending_prompts (task_id, prompt, user_seq, queued_at)
			VALUES ('task-v49', 'first', 0, 1), ('task-v49', 'second', 0, 2), ('task-v49', 'third', 0, 3);
			PRAGMA user_version = 49;`)
		kept, err := up.ListPendingPrompts(ctx, "task-v49")
		if err != nil || len(kept) != 3 {
			t.Fatalf("kept = %+v, err=%v", kept, err)
		}
		for i, want := range []string{"first", "second", "third"} {
			if kept[i].Prompt != want || kept[i].Position != 0 {
				t.Fatalf("kept[%d] = %+v", i, kept[i])
			}
		}
		if tail, err := up.AppendPendingPrompt(ctx, PendingPrompt{TaskID: "task-v49", Prompt: "fourth"}); err != nil || tail.Position != 1 {
			t.Fatalf("tail = %+v, err=%v", tail, err)
		}
		if upShape, freshShape := queueTableShape(t, up), queueTableShape(t, openTestStore(t)); fmt.Sprint(upShape) != fmt.Sprint(freshShape) {
			t.Fatalf("upgraded shape = %v, fresh = %v", upShape, freshShape)
		}
	})
}

func TestAppendPendingPromptIsAtomicAgainstConcurrentPops(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedTask(t, s, "task-append-race", func(tk *Task) { tk.Status = "running" })

	stop := make(chan struct{})
	var popWG sync.WaitGroup
	popped := 0
	popWG.Add(1)
	go func() {
		defer popWG.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			_, ok, err := s.PopPendingPrompt(ctx, "task-append-race")
			if err != nil {
				t.Errorf("pop during append: %v", err)
				return
			}
			if ok {
				popped++
			}
		}
	}()

	const appends = 500
	for i := 0; i < appends; i++ {
		p, err := s.AppendPendingPrompt(ctx, PendingPrompt{
			TaskID: "task-append-race", Prompt: fmt.Sprintf("message %d", i),
		})
		if err != nil || p.ID <= 0 || p.Position <= 0 {
			close(stop)
			popWG.Wait()
			t.Fatalf("append %d failed (%+v, %v)", i, p, err)
		}
	}
	close(stop)
	popWG.Wait()

	if popped == 0 {
		t.Fatal("racing pop never delivered a message")
	}
	if queued, err := s.ListPendingPrompts(ctx, "task-append-race"); err != nil || popped+len(queued) != appends {
		t.Fatalf("popped=%d queued=%d want %d (err=%v)", popped, len(queued), appends, err)
	}
}
