package store

import (
	"context"
	"testing"
)

func TestRoutineModelRoundTripAndMigrations(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedRoutine(t, s, "routine-insert", func(r *Routine) { r.Model = "claude-opus-5-5" })
	if got, err := s.GetRoutine(ctx, "routine-insert"); err != nil || got.Model != "claude-opus-5-5" {
		t.Fatalf("insert model = %+v, err=%v", got, err)
	}

	seedRoutine(t, s, "routine-model")
	if err := s.UpdateRoutine(ctx, "routine-model", RoutinePatch{Model: ptr("claude-sonnet-5-5")}); err != nil {
		t.Fatal(err)
	}
	if page, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Limit: 10}); err != nil || page.Routines[0].ID != "routine-model" || page.Routines[0].Model != "claude-sonnet-5-5" {
		t.Fatalf("listed = %+v, err=%v", page, err)
	}
	if err := s.UpdateRoutine(ctx, "routine-model", RoutinePatch{Model: ptr("")}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.GetRoutine(ctx, "routine-model"); got.Model != "" {
		t.Fatalf("cleared model = %q", got.Model)
	}

	for _, tc := range []struct{ name, sql string }{
		{"repair missing column", `ALTER TABLE routines DROP COLUMN model`},
		{"upgrade v42", `ALTER TABLE routines DROP COLUMN model; PRAGMA user_version = 42`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ts, path := openTempStore(t)
			seedRoutine(t, ts, "r-old")
			up := reopenAfterSQL(t, ts, path, tc.sql)
			if got, err := up.GetRoutine(ctx, "r-old"); err != nil || got.Model != "" ||
				got.Agent != "claude-code" || got.Title != "Nightly" || got.IntervalSecs != 3600 {
				t.Fatalf("repaired = %+v, err=%v", got, err)
			}
			if schemaVersionOf(t, up) != schemaVersion {
				t.Fatalf("version = %d", schemaVersionOf(t, up))
			}
		})
	}
}
