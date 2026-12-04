package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestRoutineCRUDDueSummaryAndTaskFields(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	now := NowMilli()

	r := seedRoutine(t, s, "r1", func(r *Routine) {
		r.Cwd, r.Agent, r.PermissionMode, r.Prompt = "/work/alpha", "kin", "default", "persistent original"
		r.LastError, r.IntervalSecs, r.NextDueAt, r.CreatedAt = "previous failure", 3600, now-1000, now
		r.Title, r.ConversationMode, r.Model = "Morning PRs", ConversationFresh, "model-test"
	})

	// Summary projection omits Prompt while keeping scheduling/status/failure; GetRoutine and ListRoutines remain full.
	if page, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Summary: true}); err != nil || len(page.Routines) != 1 ||
		page.Routines[0].Prompt != "" || page.Routines[0].LastError != r.LastError ||
		page.Routines[0].Cwd != r.Cwd || page.Routines[0].ConversationMode != r.ConversationMode || page.Routines[0].Model != r.Model {
		t.Fatalf("summary = %+v, err=%v", page, err)
	}
	if got, err := s.GetRoutine(ctx, "r1"); err != nil || got.Prompt != r.Prompt || got.Title != "Morning PRs" || !got.Enabled {
		t.Fatalf("get = %+v, err=%v", got, err)
	}
	if plain, err := s.ListRoutines(ctx, ListRoutinesOpts{}); err != nil || len(plain) != 1 || plain[0].Prompt != r.Prompt {
		t.Fatalf("list = %+v, err=%v", plain, err)
	}

	// Task routine tracking & unread counts.
	seedTask(t, s, "t1", func(tk *Task) {
		tk.Agent, tk.RoutineID, tk.RoutineUnread, tk.RoutineNoteworthy, tk.RoutineTLDR = "kin", "r1", true, true, "PR landed"
	})
	seedTask(t, s, "t2", func(tk *Task) { tk.Agent, tk.Status, tk.CreatedAt = "kin", "queued", now+1 })
	if got, _ := s.GetTask(ctx, "t1"); got.RoutineID != "r1" || !got.RoutineUnread || !got.RoutineNoteworthy || got.RoutineTLDR != "PR landed" {
		t.Fatalf("task routine fields = %+v", got)
	}
	if n, err := s.CountUnreadRoutineRuns(ctx); err != nil || n != 1 {
		t.Fatalf("unread = %d, err=%v", n, err)
	}
	if runs, err := s.ListTasks(ctx, ListTasksOpts{Scope: Unscoped(), RoutineID: "*", Limit: 10}); err != nil || len(runs) != 1 || runs[0].ID != "t1" {
		t.Fatalf("runs = %+v, err=%v", runs, err)
	}
	if err := s.MarkRoutineRunRead(ctx, "t1"); err != nil {
		t.Fatal(err)
	}
	if n, _ := s.CountUnreadRoutineRuns(ctx); n != 0 {
		t.Fatalf("unread after mark = %d", n)
	}

	// Due listing, disable, and delete.
	if due, err := s.ListDueRoutines(ctx, now, 10); err != nil || len(due) != 1 || due[0].ID != "r1" {
		t.Fatalf("due = %+v, err=%v", due, err)
	}
	if err := s.UpdateRoutine(ctx, "r1", RoutinePatch{Enabled: ptr(false)}); err != nil {
		t.Fatal(err)
	}
	if due, err := s.ListDueRoutines(ctx, now, 10); err != nil || len(due) != 0 {
		t.Fatalf("disabled due = %+v, err=%v", due, err)
	}
	if err := s.DeleteRoutine(ctx, "r1"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetRoutine(ctx, "r1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("after delete = %v, want ErrNotFound", err)
	}
}

func TestRoutineListingPaginationAndFilters(t *testing.T) {
	ctx := context.Background()

	t.Run("cursor search scales across 10k routines", func(t *testing.T) {
		s := openTestStore(t)
		now := NowMilli()
		for i := range 10000 {
			seedRoutine(t, s, fmt.Sprintf("routine-%05d", i), func(r *Routine) {
				r.Cwd, r.Agent, r.Prompt, r.Title = "/tmp/project", "kin", "audit repository", fmt.Sprintf("Audit %05d", i)
				r.NextDueAt, r.CreatedAt = now+int64(i), now+int64(i)
			})
		}
		var cursor string
		count := 0
		for range 200 {
			res, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Limit: 137, Before: cursor, Query: "audit"})
			if err != nil {
				t.Fatal(err)
			}
			count += len(res.Routines)
			if !res.HasMore {
				break
			}
			if res.NextCursor == "" {
				t.Fatal("HasMore without NextCursor")
			}
			cursor = res.NextCursor
		}
		if count != 10000 {
			t.Fatalf("count=%d want 10000", count)
		}
	})

	t.Run("directory failed-only and cursor across deletion", func(t *testing.T) {
		s := openTestStore(t)
		now := NowMilli()
		longCwd := "/work/" + strings.Repeat("nested/", 40) + "leaf"
		for i, tc := range []struct {
			id, cwd, outcome string
			enabled          bool
		}{
			{"alpha-old", "/work/alpha", "failed", true},
			{"alpha-new", "/work/alpha", "succeeded", false},
			{"beta", "/work/beta", "", true},
			{"long", longCwd, "", true},
		} {
			seedRoutine(t, s, tc.id, func(r *Routine) {
				r.Cwd, r.Enabled, r.LastOutcome, r.CreatedAt = tc.cwd, tc.enabled, tc.outcome, now+int64(i)
			})
		}

		if page, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Cwd: "/work/alpha"}); err != nil || len(page.Routines) != 2 {
			t.Fatalf("alpha page = %+v, err=%v", page, err)
		}
		if page, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Cwd: "/work/alpha", Enabled: ptr(true)}); err != nil || len(page.Routines) != 1 || page.Routines[0].ID != "alpha-old" {
			t.Fatalf("alpha enabled = %+v, err=%v", page, err)
		}
		if page, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Cwd: "/work/missing"}); err != nil || len(page.Routines) != 0 {
			t.Fatalf("missing cwd = %+v, err=%v", page, err)
		}
		if page, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Cwd: longCwd}); err != nil || len(page.Routines) != 1 || page.Routines[0].ID != "long" {
			t.Fatalf("long cwd = %+v, err=%v", page, err)
		}
		if page, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{FailedOnly: true}); err != nil || len(page.Routines) != 1 || page.Routines[0].ID != "alpha-old" {
			t.Fatalf("failed-only = %+v, err=%v", page, err)
		}

		// Filtered paging + cursor surviving deletion of page boundary row.
		first, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Limit: 2})
		if err != nil || !first.HasMore || len(first.Routines) != 2 {
			t.Fatalf("first page = %+v, err=%v", first, err)
		}
		if err := s.DeleteRoutine(ctx, first.Routines[1].ID); err != nil {
			t.Fatal(err)
		}
		next, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Limit: 2, Before: first.NextCursor})
		if err != nil || len(next.Routines) != 2 || next.Routines[0].ID == first.Routines[0].ID {
			t.Fatalf("next after delete = %+v, err=%v", next, err)
		}
	})
}
