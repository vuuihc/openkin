package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
)

func insertRunningTask(t *testing.T, s *Server, id string) store.Task {
	t.Helper()
	return seedTask(t, s.Store, id, func(tk *store.Task) { tk.Title = "busy"; tk.Status = "running" })
}

func appendQueuedPrompts(t *testing.T, s *Server, taskID string, texts ...string) []store.PendingPrompt {
	t.Helper()
	out := make([]store.PendingPrompt, len(texts))
	for i, text := range texts {
		p, err := s.Store.AppendPendingPrompt(t.Context(), store.PendingPrompt{
			TaskID: taskID, Prompt: text, QueuedAt: time.Now().UnixMilli(),
		})
		if err != nil {
			t.Fatal(err)
		}
		out[i] = p
	}
	return out
}

func idsBody(ids ...int64) map[string]any {
	if ids == nil {
		ids = []int64{}
	}
	return map[string]any{"ids": ids}
}

func assertQueuePrompts(t *testing.T, s *Server, taskID string, want ...string) {
	t.Helper()
	rows, err := s.Store.ListPendingPrompts(t.Context(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != len(want) {
		t.Fatalf("queue len=%d (%+v), want %v", len(rows), rows, want)
	}
	for i, w := range want {
		if rows[i].Prompt != w {
			t.Fatalf("queue[%d]=%q, want %v", i, rows[i].Prompt, want)
		}
	}
}

func TestQueuedPromptsAndInterrupt(t *testing.T) {
	s, token := newTestServer(t)
	h := s.Handler()

	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/nope/prompts", "", nil), http.StatusUnauthorized)
	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/nope/prompts", token, nil), http.StatusNotFound)

	empty := insertRunningTask(t, s, "api-queued-empty")
	if body := strings.TrimSpace(doHTTP(t, h, http.MethodGet, "/api/tasks/"+empty.ID+"/prompts", token, nil).Body.String()); body != "[]" {
		t.Fatalf("empty queue = %s", body)
	}

	// Anchor field is always present (even when 0).
	appendQueuedPrompts(t, s, empty.ID, "no anchor")
	raw := doJSON[[]map[string]json.RawMessage](t, h, http.MethodGet, "/api/tasks/"+empty.ID+"/prompts", token, nil, http.StatusOK)
	if _, ok := raw[0]["user_seq"]; !ok {
		t.Fatalf("missing user_seq in %v", raw)
	}

	// Queuing prompts preserves order and leaves task running; interrupt re-queues.
	task := insertRunningTask(t, s, "api-queued-1")
	for _, text := range []string{"first waiting", "second waiting"} {
		got := doJSON[store.Task](t, h, http.MethodPost, "/api/tasks/"+task.ID+"/prompt", token, map[string]any{"prompt": text}, http.StatusOK)
		if got.Status != "running" {
			t.Fatalf("prompt %q moved task to %s", text, got.Status)
		}
	}
	queued := doJSON[[]struct {
		Prompt  string `json:"prompt"`
		UserSeq int    `json:"user_seq"`
	}](t, h, http.MethodGet, "/api/tasks/"+task.ID+"/prompts", token, nil, http.StatusOK)
	if len(queued) != 2 || queued[0].Prompt != "first waiting" || queued[1].Prompt != "second waiting" || queued[0].UserSeq <= 0 {
		t.Fatalf("queued = %+v", queued)
	}
	stored, err := s.Store.ListPendingPrompts(t.Context(), task.ID)
	if err != nil || len(stored) != 2 || stored[0].UserSeq != queued[0].UserSeq {
		t.Fatalf("stored = %+v, err=%v", stored, err)
	}

	cutting := insertRunningTask(t, s, "api-interrupt")
	if got := doJSON[store.Task](t, h, http.MethodPost, "/api/tasks/"+cutting.ID+"/prompt", token,
		map[string]any{"prompt": "stop and do this", "interrupt": true}, http.StatusOK); got.Status != "queued" {
		t.Fatalf("interrupt status = %s, want queued", got.Status)
	}
}

func TestWithdrawQueuedPrompt(t *testing.T) {
	s, token := newTestServer(t)
	h := s.Handler()
	task := insertRunningTask(t, s, "api-withdraw-1")
	other := insertRunningTask(t, s, "api-withdraw-2")
	rows := appendQueuedPrompts(t, s, task.ID, "keep me", "take me back")

	ch := s.Engine.Bus().Subscribe()
	defer s.Engine.Bus().Unsubscribe(ch)

	mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/tasks/"+other.ID+"/prompts/"+strconv.FormatInt(rows[1].ID, 10), token, nil), http.StatusNotFound)
	mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/tasks/"+task.ID+"/prompts/"+strconv.FormatInt(rows[1].ID, 10), token, nil), http.StatusNoContent)
	assertQueuePrompts(t, s, task.ID, "keep me")

	select {
	case msg := <-ch:
		ev, ok := msg.Data.(store.Event)
		if msg.Kind != "event" || !ok || ev.Type != "notice" || ev.TaskID != task.ID {
			t.Fatalf("bus msg = %+v", msg)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("withdrawal not published on bus")
	}

	events, err := s.Store.ListEvents(t.Context(), task.ID, 0)
	if err != nil || len(events) != 1 || events[0].Type != "notice" {
		t.Fatalf("events = %+v, err=%v", events, err)
	}
	var note struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(events[0].Payload, &note); err != nil || note.Code != "prompt_withdrawn" || note.Message == "" || strings.Contains(note.Message, "take me back") {
		t.Fatalf("note = %+v (%s)", note, events[0].Payload)
	}

	// Failed/duplicate/invalid withdrawals write no extra events.
	mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/tasks/"+task.ID+"/prompts/"+strconv.FormatInt(rows[1].ID, 10), token, nil), http.StatusNotFound)
	mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/tasks/"+task.ID+"/prompts/abc", token, nil), http.StatusBadRequest)
	if after, err := s.Store.ListEvents(t.Context(), task.ID, 0); err != nil || len(after) != 1 {
		t.Fatalf("events after failed deletes = %+v", after)
	}
}

func TestReorderQueuedPrompts(t *testing.T) {
	s, token := newTestServer(t)
	h := s.Handler()
	reorder := func(taskID string, body any, want int) []byte {
		t.Helper()
		rec := doHTTP(t, h, http.MethodPut, "/api/tasks/"+taskID+"/prompts/order", token, body)
		mustStatus(t, rec, want)
		return rec.Body.Bytes()
	}

	mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/tasks/nope/prompts/order", token, idsBody()), http.StatusNotFound)

	task := insertRunningTask(t, s, "api-order")
	rows := appendQueuedPrompts(t, s, task.ID, "a", "b", "c")

	// Reject malformed/non-permutation bodies without mutating.
	for _, tc := range []struct {
		name string
		body any
		want int
	}{
		{"missing id", idsBody(rows[0].ID, rows[1].ID), http.StatusConflict},
		{"extra id", idsBody(rows[0].ID, rows[1].ID, rows[2].ID, rows[2].ID+1000), http.StatusConflict},
		{"swapped id", idsBody(rows[0].ID, rows[1].ID, rows[2].ID+1000), http.StatusConflict},
		{"duplicate", idsBody(rows[0].ID, rows[0].ID, rows[1].ID), http.StatusBadRequest},
		{"zero", idsBody(rows[0].ID, 0, rows[1].ID), http.StatusBadRequest},
		{"negative", idsBody(rows[0].ID, -3, rows[1].ID), http.StatusBadRequest},
		{"non-number", `{"ids":["nope"]}`, http.StatusBadRequest},
		{"missing field", `{}`, http.StatusBadRequest},
		{"not json", `nonsense`, http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) { reorder(task.ID, tc.body, tc.want) })
	}
	assertQueuePrompts(t, s, task.ID, "a", "b", "c")

	// Valid reorder is idempotent and matches GET.
	perm := idsBody(rows[2].ID, rows[0].ID, rows[1].ID)
	first := reorder(task.ID, perm, http.StatusOK)
	var applied []struct {
		Prompt   string `json:"prompt"`
		Position int64  `json:"position"`
	}
	if err := json.Unmarshal(first, &applied); err != nil || len(applied) != 3 {
		t.Fatalf("applied=%+v err=%v", applied, err)
	}
	for i, w := range []string{"c", "a", "b"} {
		if applied[i].Prompt != w || applied[i].Position != int64(i+1) {
			t.Fatalf("row[%d] = %+v, want (%q, %d)", i, applied[i], w, i+1)
		}
	}
	if second := reorder(task.ID, perm, http.StatusOK); string(second) != string(first) {
		t.Fatalf("repeat=%s want %s", second, first)
	}
	if listed := doHTTP(t, h, http.MethodGet, "/api/tasks/"+task.ID+"/prompts", token, nil); listed.Body.String() != string(first) {
		t.Fatalf("GET=%s want %s", listed.Body.String(), first)
	}
	assertQueuePrompts(t, s, task.ID, "c", "a", "b")

	// Popped ID returns 409 and preserves remaining order/positions.
	if _, ok, err := s.Store.PopPendingPrompt(t.Context(), task.ID); err != nil || !ok {
		t.Fatalf("pop = (%v, %v)", ok, err)
	}
	reorder(task.ID, perm, http.StatusConflict)
	assertQueuePrompts(t, s, task.ID, "a", "b")
	left, _ := s.Store.ListPendingPrompts(t.Context(), task.ID)
	if left[0].Position != 2 || left[1].Position != 3 {
		t.Fatalf("positions = %d, %d", left[0].Position, left[1].Position)
	}
}
