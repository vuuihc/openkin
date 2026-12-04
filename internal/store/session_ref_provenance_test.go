package store

import (
	"context"
	"encoding/json"
	"testing"
)

func seedTaskWithSession(t *testing.T, st *Store, id, ref, device string) Task {
	t.Helper()
	return seedTask(t, st, id, func(tk *Task) {
		tk.Agent, tk.Cwd, tk.SessionRef = "claudecode", "/tmp/project", &ref
		if device != "" {
			tk.SessionRefDeviceID = &device
		}
	})
}

func TestSessionRefProvenanceLifecycle(t *testing.T) {
	ctx, st := context.Background(), openTestStore(t)

	// Round-trip, replace clears provenance, clear removes both, retry clears both.
	seedTaskWithSession(t, st, "t-roundtrip", "sess-1", "node-abc")
	if got, err := st.GetTask(ctx, "t-roundtrip"); err != nil || got.SessionRef == nil || *got.SessionRef != "sess-1" ||
		got.SessionRefDeviceID == nil || *got.SessionRefDeviceID != "node-abc" {
		t.Fatalf("roundtrip = %+v, err=%v", got, err)
	}
	if err := st.UpdateTask(ctx, "t-roundtrip", TaskPatch{SessionRef: ptr("sess-new")}); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.GetTask(ctx, "t-roundtrip"); got.SessionRef == nil || *got.SessionRef != "sess-new" || got.SessionRefDeviceID != nil {
		t.Fatalf("replace = %+v", got)
	}

	seedTaskWithSession(t, st, "t-clear", "sess-1", "node-abc")
	if err := st.UpdateTask(ctx, "t-clear", TaskPatch{ClearSessionRef: true}); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.GetTask(ctx, "t-clear"); got.SessionRef != nil || got.SessionRefDeviceID != nil {
		t.Fatalf("clear = %+v", got)
	}

	seedTaskWithSession(t, st, "t-retry", "sess-1", "node-abc")
	ev, err := st.AppendEvent(ctx, "t-retry", "message", json.RawMessage(`{"role":"user"}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.ApplyRetryMutation(ctx, RetryMutation{
		TaskID: "t-retry", FromSeq: ev.Seq, Prompt: "again", UserPayload: json.RawMessage(`{"role":"user","text":"again"}`),
	}); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.GetTask(ctx, "t-retry"); got.SessionRef != nil || got.SessionRefDeviceID != nil {
		t.Fatalf("retry = %+v", got)
	}

	// Provenance without a ref is never stored or patched.
	seedTask(t, st, "t-orphan", func(tk *Task) { tk.SessionRefDeviceID = ptr("node-abc") })
	if got, _ := st.GetTask(ctx, "t-orphan"); got.SessionRefDeviceID != nil {
		t.Fatalf("insert without ref kept provenance: %v", *got.SessionRefDeviceID)
	}
	seedTaskWithSession(t, st, "t-patch", "sess-1", "node-abc")
	if err := st.UpdateTask(ctx, "t-patch", TaskPatch{Title: ptr("renamed"), SessionRefDeviceID: ptr("node-elsewhere")}); err == nil {
		t.Fatal("patch naming device without ref accepted")
	}
	if after, _ := st.GetTask(ctx, "t-patch"); after.Title != "t-patch" || after.SessionRefDeviceID == nil || *after.SessionRefDeviceID != "node-abc" {
		t.Fatalf("rejected patch mutated task: %+v", after)
	}
	if err := st.UpdateTask(ctx, "t-patch", TaskPatch{SessionRef: ptr("   "), SessionRefDeviceID: ptr("node-elsewhere")}); err != nil {
		t.Fatal(err)
	}
	if blanked, _ := st.GetTask(ctx, "t-patch"); blanked.SessionRefDeviceID != nil {
		t.Fatalf("blank ref kept provenance: %v", *blanked.SessionRefDeviceID)
	}
}

func TestProvenanceAddedOnPreProvenanceOpen(t *testing.T) {
	st, path := openTempStore(t)
	seedTaskWithSession(t, st, "task-before-provenance", "sess-legacy", "node-abc")
	reopened := reopenAfterSQL(t, st, path, `ALTER TABLE tasks DROP COLUMN session_ref_device_id`)
	if got, err := reopened.GetTask(context.Background(), "task-before-provenance"); err != nil ||
		got.SessionRef == nil || *got.SessionRef != "sess-legacy" || got.SessionRefDeviceID != nil {
		t.Fatalf("reopened = %+v, err=%v", got, err)
	}
}
