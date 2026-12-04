package store

import (
	"context"
	"testing"
	"time"
)

const (
	testPRRepo   = "github.com/owner/repo"
	testPRBranch = "kin/task/01PRTEST000000000000000001/g1"
	testPRTask   = "01PRTEST000000000000000001"
)

func TestPRObservationRoundTripFailuresAndOrdering(t *testing.T) {
	ctx := context.Background()

	t.Run("round trip failure preservation empty superseding and validation", func(t *testing.T) {
		s := openTestStore(t)
		if err := s.RecordPRObservation(ctx, PRObservation{
			Repo: testPRRepo, HeadBranch: testPRBranch, TaskID: testPRTask,
			Number: ptr(42), URL: "https://github.com/owner/repo/pull/42",
			Title: "Add the thing", State: "open", IsDraft: true,
			BaseBranch: "main", HeadOID: "abc123",
			CIState: CIFailure, CISummary: `{"state":"failure"}`, Source: "gh",
		}); err != nil {
			t.Fatal(err)
		}
		got, ok, err := s.GetPRObservation(ctx, testPRRepo, testPRBranch)
		if err != nil || !ok || got.Number == nil || *got.Number != 42 || !got.IsDraft ||
			got.CIState != CIFailure || got.ObservedAt == nil || got.LastError != "" {
			t.Fatalf("round trip = %+v, ok=%v, err=%v", got, ok, err)
		}

		if err := s.RecordPRFailure(ctx, testPRRepo, testPRBranch, testPRTask, "network is down", time.Time{}); err != nil {
			t.Fatal(err)
		}
		after, _, err := s.GetPRObservation(ctx, testPRRepo, testPRBranch)
		if err != nil || after.Number == nil || *after.Number != 42 || after.State != "open" ||
			after.CIState != CIFailure || *after.ObservedAt != *got.ObservedAt ||
			after.LastError != "network is down" || after.AttemptedAt < got.AttemptedAt {
			t.Fatalf("failure overwrote success fields: before=%+v after=%+v", got, after)
		}

		// Failure on unknown branch creates row with nil ObservedAt/Number.
		if err := s.RecordPRFailure(ctx, testPRRepo, "unknown-branch", testPRTask, "no credentials", time.Time{}); err != nil {
			t.Fatal(err)
		}
		unk, ok, err := s.GetPRObservation(ctx, testPRRepo, "unknown-branch")
		if err != nil || !ok || unk.ObservedAt != nil || unk.Number != nil || unk.LastError != "no credentials" {
			t.Fatalf("unknown branch failure = %+v, ok=%v, err=%v", unk, ok, err)
		}

		// Successful empty answer supersedes older PR number and clears CI state.
		if err := s.RecordPRObservation(ctx, PRObservation{
			Repo: testPRRepo, HeadBranch: testPRBranch, TaskID: testPRTask,
		}); err != nil {
			t.Fatal(err)
		}
		cleared, _, err := s.GetPRObservation(ctx, testPRRepo, testPRBranch)
		if err != nil || cleared.Number != nil || cleared.ObservedAt == nil || cleared.CIState != "" {
			t.Fatalf("empty answer = %+v, err=%v", cleared, err)
		}

		if err := s.RecordPRObservation(ctx, PRObservation{Repo: "x"}); err == nil {
			t.Fatal("missing head_branch and task_id accepted")
		}
		if err := s.RecordPRFailure(ctx, "x", "", "", "why", time.Time{}); err == nil {
			t.Fatal("missing head_branch failure accepted")
		}
	})

	t.Run("freshness and attempt ordering", func(t *testing.T) {
		s := openTestStore(t)
		base := time.Now().Add(-time.Minute)
		later := base.Add(2 * time.Second).UnixMilli()
		earlier := base.UnixMilli()

		// Newer answer stands over older answer.
		for _, obs := range []PRObservation{
			{Repo: testPRRepo, HeadBranch: "b1", TaskID: testPRTask, Number: ptr(9), State: "closed", ObservedAt: &later, AttemptedAt: later},
			{Repo: testPRRepo, HeadBranch: "b1", TaskID: testPRTask, Number: ptr(7), State: "open", ObservedAt: &earlier, AttemptedAt: earlier},
		} {
			if err := s.RecordPRObservation(ctx, obs); err != nil {
				t.Fatal(err)
			}
		}
		got, _, _ := s.GetPRObservation(ctx, testPRRepo, "b1")
		if got.Number == nil || *got.Number != 9 || got.State != "closed" || *got.ObservedAt != later {
			t.Fatalf("b1 = %+v, want newer #9", got)
		}

		// Success older than latest failed attempt updates answer without clearing newer failure.
		t1, t2, t3 := base.Add(time.Second).UnixMilli(), base.Add(2*time.Second).UnixMilli(), base.Add(3*time.Second)
		if err := s.RecordPRObservation(ctx, PRObservation{Repo: testPRRepo, HeadBranch: "b2", TaskID: testPRTask, Number: ptr(1), State: "open", ObservedAt: &t1, AttemptedAt: t1}); err != nil {
			t.Fatal(err)
		}
		if err := s.RecordPRFailure(ctx, testPRRepo, "b2", testPRTask, "network is down", t3); err != nil {
			t.Fatal(err)
		}
		if err := s.RecordPRObservation(ctx, PRObservation{Repo: testPRRepo, HeadBranch: "b2", TaskID: testPRTask, Number: ptr(2), State: "open", ObservedAt: &t2, AttemptedAt: t2}); err != nil {
			t.Fatal(err)
		}
		got2, _, _ := s.GetPRObservation(ctx, testPRRepo, "b2")
		if got2.Number == nil || *got2.Number != 2 || *got2.ObservedAt != t2 || got2.AttemptedAt != t3.UnixMilli() || got2.LastError != "network is down" {
			t.Fatalf("b2 = %+v", got2)
		}

		// Older failure does not overwrite newer attempt.
		if err := s.RecordPRObservation(ctx, PRObservation{Repo: testPRRepo, HeadBranch: "b3", TaskID: testPRTask, Number: ptr(4), State: "open", ObservedAt: &later, AttemptedAt: later}); err != nil {
			t.Fatal(err)
		}
		if err := s.RecordPRFailure(ctx, testPRRepo, "b3", testPRTask, "stale failure", base); err != nil {
			t.Fatal(err)
		}
		got3, _, _ := s.GetPRObservation(ctx, testPRRepo, "b3")
		if got3.LastError != "" || got3.AttemptedAt != later {
			t.Fatalf("b3 = %+v", got3)
		}
	})

	t.Run("comments cursor and reviews preservation", func(t *testing.T) {
		s := openTestStore(t)
		const twoReviews = `[{"author":"octocat","state":"APPROVED","body":"looks good"},{"author":"hubot","state":"CHANGES_REQUESTED","body":"please add a test"}]`
		if err := s.RecordPRObservation(ctx, PRObservation{
			Repo: testPRRepo, HeadBranch: testPRBranch, TaskID: testPRTask,
			Number: ptr(42), State: "open", Reviews: twoReviews,
		}); err != nil {
			t.Fatal(err)
		}
		if err := s.AdvancePRCommentsSeen(ctx, testPRRepo, testPRBranch, 9001); err != nil {
			t.Fatal(err)
		}
		if err := s.AdvancePRCommentsSeen(ctx, testPRRepo, testPRBranch, 50); err != nil {
			t.Fatal(err)
		}
		if err := s.RecordPRFailure(ctx, testPRRepo, testPRBranch, testPRTask, "timeout", time.Time{}); err != nil {
			t.Fatal(err)
		}
		if err := s.RecordPRObservation(ctx, PRObservation{
			Repo: testPRRepo, HeadBranch: testPRBranch, TaskID: testPRTask,
			Number: ptr(42), State: "open", Title: "renamed", CIState: CIPending,
		}); err != nil {
			t.Fatal(err)
		}
		got, _, _ := s.GetPRObservation(ctx, testPRRepo, testPRBranch)
		if got.CommentsSeen != 9001 || got.Reviews != twoReviews || got.Title != "renamed" {
			t.Fatalf("preserved cursors/reviews failed: %+v", got)
		}

		// Unread branch reads ""; explicit "[]" clears stored reviews.
		if err := s.RecordPRObservation(ctx, PRObservation{
			Repo: testPRRepo, HeadBranch: testPRBranch + "-unread", TaskID: testPRTask, Number: ptr(43), State: "open",
		}); err != nil {
			t.Fatal(err)
		}
		if unread, _, _ := s.GetPRObservation(ctx, testPRRepo, testPRBranch+"-unread"); unread.Reviews != "" {
			t.Fatalf("unread reviews = %q", unread.Reviews)
		}
		if err := s.RecordPRObservation(ctx, PRObservation{
			Repo: testPRRepo, HeadBranch: testPRBranch, TaskID: testPRTask, Number: ptr(42), State: "open", Reviews: "[]",
		}); err != nil {
			t.Fatal(err)
		}
		if empty, _, _ := s.GetPRObservation(ctx, testPRRepo, testPRBranch); empty.Reviews != "[]" {
			t.Fatalf("cleared reviews = %q", empty.Reviews)
		}
	})
}

func TestPRObservationWatchSetAndListing(t *testing.T) {
	ctx := context.Background()

	cases := []struct {
		name         string
		seedTasks    func(*testing.T, *Store)
		observations []PRObservation
		failBranch   string
		wantBranches []string
	}{
		{
			name:      "selects only open rows with existing task",
			seedTasks: func(t *testing.T, s *Store) { seedTask(t, s, testPRTask) },
			observations: []PRObservation{
				{Repo: testPRRepo, HeadBranch: "branch-open", TaskID: testPRTask, Number: ptr(1), State: "open"},
				{Repo: testPRRepo, HeadBranch: "branch-merged", TaskID: testPRTask, Number: ptr(2), State: "merged"},
				{Repo: testPRRepo, HeadBranch: "branch-none", TaskID: testPRTask},
				{Repo: testPRRepo, HeadBranch: "orphan", TaskID: "01GONETASK", Number: ptr(3), State: "open"},
			},
			failBranch:   "branch-failed",
			wantBranches: []string{"branch-open"},
		},
		{
			name: "skips remote row whose checkout switched branches",
			seedTasks: func(t *testing.T, s *Store) {
				seedTask(t, s, testPRTask, func(tk *Task) {
					tk.ExecutingDeviceID, tk.WorkspaceRepo, tk.WorkspaceBranch = "node-1", testPRRepo, "feature/new"
				})
			},
			observations: []PRObservation{
				{Repo: testPRRepo, HeadBranch: "feature/old", TaskID: testPRTask, Number: ptr(1), State: "open"},
				{Repo: testPRRepo, HeadBranch: "feature/new", TaskID: testPRTask, Number: ptr(2), State: "open"},
			},
			wantBranches: []string{"feature/new"},
		},
		{
			name: "keeps remote row with blank task branch",
			seedTasks: func(t *testing.T, s *Store) {
				seedTask(t, s, testPRTask, func(tk *Task) {
					tk.ExecutingDeviceID, tk.WorkspaceRepo = "node-1", testPRRepo
				})
			},
			observations: []PRObservation{{Repo: testPRRepo, HeadBranch: "feature/scratch", TaskID: testPRTask, Number: ptr(1), State: "open"}},
			wantBranches: []string{"feature/scratch"},
		},
		{
			name: "keeps local row despite different task branch",
			seedTasks: func(t *testing.T, s *Store) {
				seedTask(t, s, testPRTask, func(tk *Task) {
					tk.WorkspaceRepo, tk.WorkspaceBranch = testPRRepo, "something/else"
				})
			},
			observations: []PRObservation{{Repo: testPRRepo, HeadBranch: "feature/scratch", TaskID: testPRTask, Number: ptr(1), State: "open"}},
			wantBranches: []string{"feature/scratch"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := openTestStore(t)
			tc.seedTasks(t, s)
			for _, o := range tc.observations {
				if err := s.RecordPRObservation(ctx, o); err != nil {
					t.Fatal(err)
				}
			}
			if tc.failBranch != "" {
				if err := s.RecordPRFailure(ctx, testPRRepo, tc.failBranch, testPRTask, "x", time.Time{}); err != nil {
					t.Fatal(err)
				}
			}
			got, err := s.ListOpenPRObservations(ctx, 10)
			if err != nil {
				t.Fatal(err)
			}
			var branches []string
			for _, g := range got {
				branches = append(branches, g.HeadBranch)
			}
			if !sameIDs(branches, tc.wantBranches) {
				t.Fatalf("watch branches = %v, want %v", branches, tc.wantBranches)
			}
			if limited, err := s.ListOpenPRObservations(ctx, 0); err != nil || len(limited) != 0 {
				t.Fatalf("limit 0 = %d, err=%v", len(limited), err)
			}
		})
	}

	s := openTestStore(t)
	for _, o := range []PRObservation{
		{Repo: testPRRepo, HeadBranch: "g1", TaskID: testPRTask, Number: ptr(1), State: "open"},
		{Repo: testPRRepo, HeadBranch: "g2", TaskID: testPRTask, Number: ptr(1), State: "open"},
		{Repo: testPRRepo, HeadBranch: "other", TaskID: "01OTHER", Number: ptr(2), State: "open"},
	} {
		if err := s.RecordPRObservation(ctx, o); err != nil {
			t.Fatal(err)
		}
	}
	if byTask, err := s.ListPRObservationsByTask(ctx, testPRTask); err != nil || len(byTask) != 2 {
		t.Fatalf("ListPRObservationsByTask = %+v, err=%v", byTask, err)
	}
}

func TestPRObservationMigrationsAndSchema(t *testing.T) {
	ctx := context.Background()

	s := openTestStore(t)
	var notNull int
	var dflt string
	if err := s.db.QueryRowContext(ctx, `SELECT "notnull", dflt_value FROM pragma_table_info('pr_observations') WHERE name = 'reviews'`).Scan(&notNull, &dflt); err != nil || notNull != 1 || dflt != "''" {
		t.Fatalf("reviews schema = (%d, %q), err=%v", notNull, dflt, err)
	}

	t.Run("upgrade from v36", func(t *testing.T) {
		s, path := openTempStore(t)
		seedTask(t, s, "01PRUP36", func(tk *Task) { tk.Status = "queued" })
		up := reopenAfterSQL(t, s, path, `
			DROP INDEX IF EXISTS idx_pr_observations_open;
			DROP INDEX IF EXISTS idx_pr_observations_task;
			DROP TABLE pr_observations;
			PRAGMA user_version = 36;`)
		if schemaVersionOf(t, up) != schemaVersion || !tableExists(t, up, "pr_observations") {
			t.Fatalf("upgrade from v36 failed: version=%d", schemaVersionOf(t, up))
		}
		if _, err := up.GetTask(ctx, "01PRUP36"); err != nil {
			t.Fatal(err)
		}
		if err := up.RecordPRObservation(ctx, PRObservation{Repo: testPRRepo, HeadBranch: testPRBranch, TaskID: "01PRUP36", Number: ptr(7), State: "open"}); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("upgrade from v48 preserves row and adds reviews", func(t *testing.T) {
		s, path := openTempStore(t)
		if err := s.RecordPRObservation(ctx, PRObservation{
			Repo: testPRRepo, HeadBranch: testPRBranch, TaskID: testPRTask,
			Number: ptr(42), URL: "https://github.com/owner/repo/pull/42", Title: "Add the thing",
			State: "open", BaseBranch: "main", CIState: CISuccess, CISummary: `{"state":"success"}`, Source: "gh",
		}); err != nil {
			t.Fatal(err)
		}
		up := reopenAfterSQL(t, s, path, `ALTER TABLE pr_observations DROP COLUMN reviews; PRAGMA user_version = 48;`)
		after, ok, err := up.GetPRObservation(ctx, testPRRepo, testPRBranch)
		if err != nil || !ok || after.Reviews != "" || *after.Number != 42 || after.Title != "Add the thing" || after.CISummary != `{"state":"success"}` {
			t.Fatalf("upgraded row = %+v, ok=%v, err=%v", after, ok, err)
		}
		const twoReviews = `[{"author":"octocat","state":"APPROVED"}]`
		if err := up.RecordPRObservation(ctx, PRObservation{Repo: testPRRepo, HeadBranch: testPRBranch, TaskID: testPRTask, Number: ptr(42), State: "open", Reviews: twoReviews}); err != nil {
			t.Fatal(err)
		}
		if got, _, _ := up.GetPRObservation(ctx, testPRRepo, testPRBranch); got.Reviews != twoReviews {
			t.Fatalf("reviews after upgrade = %q", got.Reviews)
		}
	})
}
