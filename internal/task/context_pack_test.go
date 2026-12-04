package task

import (
	"context"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
)

func TestHandoffContextPackingAndWorkerNarrationFilter(t *testing.T) {
	ctx := context.Background()
	appendMsg := func(st *store.Store, taskID string, p map[string]any) {
		t.Helper()
		if _, err := st.AppendEvent(ctx, taskID, "message", mustJSON(p)); err != nil {
			t.Fatal(err)
		}
	}

	t.Run("keeps recent turns in chronological order", func(t *testing.T) {
		st := openMemStore(t)
		const id = "01TESTCONTEXT00000000000000"
		insertTask(t, st, store.Task{ID: id, Agent: "kin", Status: StatusSucceeded})
		for range 30 {
			appendMsg(st, id, map[string]any{
				"role": "assistant", "content": []map[string]string{{"type": "text", "text": strings.Repeat("OLD ", 200)}},
				"partial": false, "source": "kin", "visibility": map[string]bool{"user": true, "task": true},
			})
		}
		for _, m := range []struct{ role, text string }{
			{"user", "RECENT_USER_TURN about context packing"},
			{"assistant", "RECENT_ASSISTANT_REPLY we will fix newest-first"},
		} {
			appendMsg(st, id, map[string]any{
				"role": m.role, "content": []map[string]string{{"type": "text", "text": m.text}},
				"partial": false, "agent": m.role, "speaker": m.role, "source": "follow_up",
				"visibility": map[string]bool{"user": true, "task": true},
			})
		}
		got := NewEngineFromAdapters(st, map[string]adapter.Adapter{}, NewBus(), 1).handoffContext(ctx, id)
		uIdx, aIdx := strings.Index(got, "RECENT_USER_TURN"), strings.Index(got, "RECENT_ASSISTANT_REPLY")
		if uIdx < 0 || aIdx < 0 || uIdx > aIdx {
			t.Fatalf("handoff=%s", got)
		}
	})

	t.Run("excludes worker narration but keeps orchestrator summary", func(t *testing.T) {
		st := openMemStore(t)
		const id = "01TESTHANDOFFWORKER000000000"
		insertTask(t, st, store.Task{ID: id, Agent: "kin", Status: StatusSucceeded})
		appendMsg(st, id, map[string]any{
			"role": "user", "speaker": "user", "source": "follow_up", "partial": false,
			"content":    []map[string]string{{"type": "text", "text": "HOST_ASKED_FOR_THE_PARSE_FIX"}},
			"visibility": map[string]bool{"user": true, "task": true},
		})
		appendMsg(st, id, map[string]any{
			"role": "assistant", "speaker": "codex", "agent": "codex", "source": "codex", "partial": false,
			"content":    []map[string]string{{"type": "text", "text": "WORKER_NARRATION_I_AM_READING_THE_PARSER_NOW"}},
			"visibility": map[string]bool{"user": false, "task": true},
		})
		appendMsg(st, id, map[string]any{
			"role": "assistant", "speaker": "kin", "source": "orchestrator", "partial": false,
			"content":    []map[string]string{{"type": "text", "text": "ORCHESTRATOR_SUMMARY_worker_fixed_the_parser"}},
			"visibility": map[string]bool{"user": false, "task": true},
		})
		got := NewEngineFromAdapters(st, map[string]adapter.Adapter{}, NewBus(), 1).handoffContext(ctx, id)
		if !strings.Contains(got, "HOST_ASKED_FOR_THE_PARSE_FIX") ||
			!strings.Contains(got, "ORCHESTRATOR_SUMMARY_worker_fixed_the_parser") ||
			strings.Contains(got, "WORKER_NARRATION") {
			t.Fatalf("handoff=%s", got)
		}
	})
}
