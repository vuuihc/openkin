package store

import (
	"context"
	"testing"
)

func TestRoutineConversationModeAndNormalization(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedRoutine(t, s, "routine-mode")
	if got, err := s.GetRoutine(ctx, "routine-mode"); err != nil || got.ConversationMode != ConversationContinue {
		t.Fatalf("default mode = %+v, err=%v", got, err)
	}
	if err := s.UpdateRoutine(ctx, "routine-mode", RoutinePatch{ConversationMode: ptr(ConversationFresh)}); err != nil {
		t.Fatal(err)
	}
	if page, err := s.ListRoutinesPage(ctx, ListRoutinesOpts{Limit: 10}); err != nil || len(page.Routines) != 1 || page.Routines[0].ConversationMode != ConversationFresh {
		t.Fatalf("listed after patch = %+v, err=%v", page, err)
	}
	if err := s.UpdateRoutine(ctx, "routine-mode", RoutinePatch{ConversationMode: ptr(ConversationContinue)}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.GetRoutine(ctx, "routine-mode"); got.ConversationMode != ConversationContinue {
		t.Fatalf("mode after clear = %q", got.ConversationMode)
	}

	seedRoutine(t, s, "routine-fresh", func(r *Routine) { r.ConversationMode = ConversationFresh })
	if got, _ := s.GetRoutine(ctx, "routine-fresh"); got.ConversationMode != ConversationFresh {
		t.Fatalf("insert fresh = %q", got.ConversationMode)
	}

	for _, tc := range []struct{ in, want string }{
		{"", ConversationContinue},
		{"continue", ConversationContinue},
		{"  CONTINUE  ", ConversationContinue},
		{"fresh", ConversationFresh},
		{" FRESH ", ConversationFresh},
		{"whatever-a-future-build-writes", ConversationContinue},
	} {
		if got := NormalizeConversationMode(tc.in); got != tc.want {
			t.Fatalf("NormalizeConversationMode(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	if RoutineStartsFreshConversation("") || !RoutineStartsFreshConversation(ConversationFresh) {
		t.Fatal("RoutineStartsFreshConversation mismatch")
	}
}

func TestRoutineConversationMigrations(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct{ name, sql string }{
		{"repair missing column", `ALTER TABLE routines DROP COLUMN conversation_mode`},
		{"upgrade v47", `ALTER TABLE routines DROP COLUMN conversation_mode; PRAGMA user_version = 47`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, path := openTempStore(t)
			seedRoutine(t, s, "r-old")
			up := reopenAfterSQL(t, s, path, tc.sql)
			if got, err := up.GetRoutine(ctx, "r-old"); err != nil || got.ConversationMode != ConversationContinue ||
				got.Agent != "claude-code" || got.Title != "Nightly" || got.IntervalSecs != 3600 {
				t.Fatalf("repaired = %+v, err=%v", got, err)
			}
			if schemaVersionOf(t, up) != schemaVersion {
				t.Fatalf("version = %d", schemaVersionOf(t, up))
			}
		})
	}
}
