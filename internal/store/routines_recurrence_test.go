package store

import (
	"context"
	"testing"
)

func TestRoutineRecurrenceRoundTripAndRepair(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	rule := `{"kind":"weekdays","hour":9,"minute":0,"time_zone":"Asia/Shanghai"}`
	seedRoutine(t, s, "r-rule", func(r *Routine) { r.Recurrence = rule })
	seedRoutine(t, s, "r-empty")

	if got, err := s.GetRoutine(ctx, "r-rule"); err != nil || got.Recurrence != rule || got.IntervalSecs != 3600 {
		t.Fatalf("rule routine = %+v, err=%v", got, err)
	}
	if got, err := s.GetRoutine(ctx, "r-empty"); err != nil || got.Recurrence != "" {
		t.Fatalf("empty routine = %+v, err=%v", got, err)
	}
	if list, err := s.ListRoutines(ctx, ListRoutinesOpts{}); err != nil || len(list) != 2 {
		t.Fatalf("list = %+v, err=%v", list, err)
	}

	daily := `{"kind":"daily","hour":18,"minute":30}`
	if err := s.UpdateRoutine(ctx, "r-empty", RoutinePatch{Recurrence: &daily, NextDueAt: ptr(int64(99))}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.GetRoutine(ctx, "r-empty"); got.Recurrence != daily || got.NextDueAt != 99 {
		t.Fatalf("after patch = %+v", got)
	}
	if err := s.UpdateRoutine(ctx, "r-empty", RoutinePatch{Recurrence: ptr("")}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.GetRoutine(ctx, "r-empty"); got.Recurrence != "" {
		t.Fatalf("after clear = %q", got.Recurrence)
	}

	// Pre-recurrence column repair on open.
	ts, path := openTempStore(t)
	seedRoutine(t, ts, "r-old")
	up := reopenAfterSQL(t, ts, path, `ALTER TABLE routines DROP COLUMN recurrence`)
	if got, err := up.GetRoutine(ctx, "r-old"); err != nil || got.Recurrence != "" || got.Title != "Nightly" || got.IntervalSecs != 3600 {
		t.Fatalf("repaired = %+v, err=%v", got, err)
	}
}
