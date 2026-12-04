package store

import (
	"context"
	"encoding/json"
	"testing"
)

func insertShare(t *testing.T, s *Store, id, taskID, hash string, createdAt, expiresAt int64) {
	t.Helper()
	if err := s.InsertSessionShare(context.Background(), SessionShare{
		ID: id, TaskID: taskID, TokenHash: hash, CreatedAt: createdAt, ExpiresAt: expiresAt,
	}); err != nil {
		t.Fatal(err)
	}
}

func TestSessionShareLifecycleExpiryAndCascade(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	insertShare(t, s, "share-a", "task-a", "hash-a", 1000, 0)
	insertShare(t, s, "share-b", "task-b", "hash-b", 1000, 2000)

	if sh, ok, err := s.ActiveSessionShare(ctx, "task-a", 1500); err != nil || !ok || sh.ID != "share-a" {
		t.Fatalf("active share = %+v, ok=%v, err=%v", sh, ok, err)
	}
	if sh, ok, err := s.SessionShareByTokenHash(ctx, "hash-a", 1500); err != nil || !ok || sh.TaskID != "task-a" {
		t.Fatalf("by token = %+v, ok=%v, err=%v", sh, ok, err)
	}

	// Revoking task-a disables only task-a and is idempotent.
	if _, err := s.RevokeSessionShares(ctx, "task-a", 1600); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := s.ActiveSessionShare(ctx, "task-a", 1700); ok {
		t.Fatal("revoked share still active")
	}
	if _, ok, _ := s.SessionShareByTokenHash(ctx, "hash-a", 1700); ok {
		t.Fatal("revoked share still resolves by token")
	}
	if n, err := s.RevokeSessionShares(ctx, "task-a", 1800); err != nil || n != 0 {
		t.Fatalf("second revoke = %d, %v", n, err)
	}

	// Expiry boundary on task-b.
	if _, ok, _ := s.ActiveSessionShare(ctx, "task-b", 1999); !ok {
		t.Fatal("share dead before expiry")
	}
	if _, ok, _ := s.ActiveSessionShare(ctx, "task-b", 2000); ok {
		t.Fatal("share live at expiry")
	}
	if _, ok, _ := s.SessionShareByTokenHash(ctx, "hash-b", 2000); ok {
		t.Fatal("expired share resolves by token")
	}

	// Deleting task cascades its share.
	seedTask(t, s, "task-gone", func(tk *Task) { tk.Agent, tk.Status = "kin", "finished" })
	insertShare(t, s, "share-gone", "task-gone", "hash-gone", 1000, 0)
	if err := s.DeleteTask(ctx, "task-gone"); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := s.SessionShareByTokenHash(ctx, "hash-gone", 2000); ok {
		t.Fatal("deleted task share survived")
	}
}

func TestSessionShareReconcileAndListMessageEvents(t *testing.T) {
	ctx := context.Background()
	s, path := openTempStore(t)
	reopened := reopenAfterSQL(t, s, path, `DROP TABLE session_shares`)
	if err := reopened.InsertSessionShare(ctx, SessionShare{ID: "share-r", TaskID: "task-r", TokenHash: "hash-r", CreatedAt: 1}); err != nil {
		t.Fatalf("insert after reconcile: %v", err)
	}

	seedTask(t, reopened, "task-m", func(tk *Task) { tk.Agent, tk.Status = "kin", "running" })
	for _, ev := range []struct{ typ, payload string }{
		{"message", `{"role":"user","content":[{"type":"text","text":"hi"}]}`},
		{"tool_use", `{"name":"Bash"}`},
		{"message", `{"role":"assistant","content":[{"type":"text","text":"hello"}]}`},
	} {
		if _, err := reopened.AppendEvent(ctx, "task-m", ev.typ, json.RawMessage(ev.payload)); err != nil {
			t.Fatal(err)
		}
	}
	events, err := reopened.ListMessageEvents(ctx, "task-m", 0)
	if err != nil || len(events) != 2 || events[0].Seq >= events[1].Seq || events[0].Type != "message" || events[1].Type != "message" {
		t.Fatalf("ListMessageEvents = %+v, err=%v", events, err)
	}
	if limited, err := reopened.ListMessageEvents(ctx, "task-m", 1); err != nil || len(limited) != 1 || limited[0].Seq != events[1].Seq {
		t.Fatalf("limited = %+v, err=%v", limited, err)
	}
}
