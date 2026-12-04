package store

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
)

func TestTaskChangeFeedPagingDeletesAndCursors(t *testing.T) {
	ctx := context.Background()

	t.Run("updates deletions idle feed and cursor monotonicity", func(t *testing.T) {
		s := openTestStore(t)
		for _, id := range []string{"task-a", "task-b", "task-c"} {
			seedTask(t, s, id, func(tk *Task) { tk.Agent, tk.Status = "codex", "running" })
		}
		if _, err := s.AppendEvent(ctx, "task-a", "agent_message", json.RawMessage(`{"text":"hi"}`)); err != nil {
			t.Fatal(err)
		}
		if err := s.UpdateTask(ctx, "task-b", TaskPatch{Title: ptr("renamed")}); err != nil {
			t.Fatal(err)
		}
		if err := s.DeleteTask(ctx, "task-c"); err != nil {
			t.Fatal(err)
		}

		page, err := s.ListTaskChangesSince(ctx, 0, 0, Unscoped())
		if err != nil || page.HasMore || page.NextCursor <= 0 || fmt.Sprint(page.Deleted) != "[task-c]" {
			t.Fatalf("page = %+v, err=%v", page, err)
		}
		var ids []string
		for _, tk := range page.Tasks {
			ids = append(ids, tk.ID)
		}
		if fmt.Sprint(ids) != "[task-a task-b]" {
			t.Fatalf("changed tasks = %v", ids)
		}
		if idle, err := s.ListTaskChangesSince(ctx, page.NextCursor, 0, Unscoped()); err != nil ||
			len(idle.Tasks) != 0 || len(idle.Deleted) != 0 || idle.HasMore || idle.NextCursor != page.NextCursor {
			t.Fatalf("idle = %+v, err=%v", idle, err)
		}

		// Deleting the most recently changed task advances cursor past it and exposes its tombstone.
		seedTask(t, s, "task-newest", func(tk *Task) { tk.Agent, tk.Status = "codex", "running" })
		newest := *taskHubSeq(t, s, "task-newest")
		if err := s.DeleteTask(ctx, "task-newest"); err != nil {
			t.Fatal(err)
		}
		if delPage, err := s.ListTaskChangesSince(ctx, newest, 0, Unscoped()); err != nil ||
			len(delPage.Deleted) != 1 || delPage.Deleted[0] != "task-newest" || delPage.NextCursor <= newest {
			t.Fatalf("tombstone at own cursor = %+v, err=%v", delPage, err)
		}
		seedTask(t, s, "task-d", func(tk *Task) { tk.Agent, tk.Status = "codex", "running" })
		if got := taskHubSeq(t, s, "task-d"); got == nil || *got <= newest {
			t.Fatalf("new task cursor = %v, want > %d", got, newest)
		}
	})

	t.Run("paging without skipping", func(t *testing.T) {
		s := openTestStore(t)
		for i := range 5 {
			seedTask(t, s, fmt.Sprintf("task-%d", i), func(tk *Task) { tk.Agent, tk.Status = "codex", "running" })
		}
		if err := s.DeleteTask(ctx, "task-2"); err != nil {
			t.Fatal(err)
		}
		var seen, deleted []string
		var cursor int64
		pages := 0
		for {
			page, err := s.ListTaskChangesSince(ctx, cursor, 2, Unscoped())
			if err != nil {
				t.Fatal(err)
			}
			pages++
			for _, tk := range page.Tasks {
				seen = append(seen, tk.ID)
			}
			deleted = append(deleted, page.Deleted...)
			if page.NextCursor < cursor {
				t.Fatalf("cursor regressed: %d -> %d", cursor, page.NextCursor)
			}
			cursor = page.NextCursor
			if !page.HasMore || pages > 10 {
				break
			}
		}
		if pages != 3 || fmt.Sprint(seen) != "[task-0 task-1 task-3 task-4]" || fmt.Sprint(deleted) != "[task-2]" {
			t.Fatalf("pages=%d seen=%v deleted=%v", pages, seen, deleted)
		}
	})
}

func TestTaskChangeFeedScopingAndUpgrade(t *testing.T) {
	ctx := context.Background()

	t.Run("owner scoping hides other accounts without stalling", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "task-a", func(tk *Task) { tk.OwnerUserID, tk.Status = "user-a", "running" })
		seedTask(t, s, "task-b", func(tk *Task) { tk.OwnerUserID, tk.Status = "user-b", "running" })
		seedTask(t, s, "task-orphan", func(tk *Task) { tk.Status = "running" })
		if err := s.DeleteTask(ctx, "task-b"); err != nil {
			t.Fatal(err)
		}

		member, err := s.ListTaskChangesSince(ctx, 0, 0, OwnedBy("user-a"))
		if err != nil || len(member.Tasks) != 1 || member.Tasks[0].ID != "task-a" ||
			len(member.Deleted) != 0 || member.NextCursor != *taskHubSeq(t, s, "task-a") {
			t.Fatalf("member = %+v, err=%v", member, err)
		}
		if holder, err := s.ListTaskChangesSince(ctx, 0, 0, Unscoped()); err != nil ||
			len(holder.Tasks) != 2 || fmt.Sprint(holder.Deleted) != "[task-b]" {
			t.Fatalf("holder = %+v, err=%v", holder, err)
		}
		seedTask(t, s, "task-a2", func(tk *Task) { tk.OwnerUserID, tk.Status = "user-a", "running" })
		if resumed, err := s.ListTaskChangesSince(ctx, member.NextCursor, 0, OwnedBy("user-a")); err != nil ||
			len(resumed.Tasks) != 1 || resumed.Tasks[0].ID != "task-a2" || resumed.NextCursor <= member.NextCursor {
			t.Fatalf("resumed = %+v, err=%v", resumed, err)
		}
		if stranger, err := s.ListTaskChangesSince(ctx, 0, 0, OwnedBy("user-nobody")); err != nil ||
			len(stranger.Tasks) != 0 || len(stranger.Deleted) != 0 {
			t.Fatalf("stranger = %+v, err=%v", stranger, err)
		}
	})

	t.Run("upgrade from v34 numbers pre-cursor tasks", func(t *testing.T) {
		s, path := openTempStore(t)
		seedTask(t, s, "task-a")
		seedTask(t, s, "task-b")
		up := reopenAfterSQL(t, s, path, `DROP TABLE task_tombstones; UPDATE tasks SET hub_seq = NULL; PRAGMA user_version = 34`)
		page, err := up.ListTaskChangesSince(ctx, 0, 0, Unscoped())
		if err != nil || len(page.Tasks) != 2 {
			t.Fatalf("upgraded page = %+v, err=%v", page, err)
		}
		for _, tk := range page.Tasks {
			if tk.HubSeq == nil || *tk.HubSeq == 0 {
				t.Fatalf("task %s has no cursor", tk.ID)
			}
		}
		seedTask(t, up, "task-c")
		if got := taskHubSeq(t, up, "task-c"); got == nil || *got <= page.NextCursor {
			t.Fatalf("new task cursor = %v, want > %d", got, page.NextCursor)
		}
	})
}
