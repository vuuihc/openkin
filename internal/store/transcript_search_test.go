package store

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func seedTranscriptTask(t *testing.T, s *Store, id, title, owner string) {
	t.Helper()
	seedTask(t, s, id, func(tk *Task) { tk.Title, tk.Status, tk.OwnerUserID = title, "finished", owner })
}

func appendMessage(t *testing.T, s *Store, taskID, payload string) {
	t.Helper()
	if _, err := s.AppendEvent(context.Background(), taskID, "message", []byte(payload)); err != nil {
		t.Fatal(err)
	}
}

func message(role string, blocks ...map[string]any) string {
	raw, err := json.Marshal(map[string]any{"role": role, "content": blocks})
	if err != nil {
		panic(err)
	}
	return string(raw)
}

func textBlock(text string) map[string]any { return map[string]any{"type": "text", "text": text} }

func TestSearchTranscriptBehavior(t *testing.T) {
	ctx := context.Background()

	t.Run("finds prose in both roles newest first without json scaffolding", func(t *testing.T) {
		s := openTestStore(t)
		seedTranscriptTask(t, s, "01TR01", "Deploy notes", "")
		appendMessage(t, s, "01TR01", message("user", textBlock("how do we roll back the UNIQUE_TOKEN service?")))
		appendMessage(t, s, "01TR01", message("assistant", textBlock("Run the UNIQUE_TOKEN rollback script.")))

		hits, truncated, err := s.SearchTranscript(ctx, TranscriptSearchOpts{Scope: TaskScope{All: true}, Query: "unique_token"})
		if err != nil || truncated || len(hits) != 2 || hits[0].Role != "assistant" || hits[1].Role != "user" ||
			hits[0].TaskTitle != "Deploy notes" || !strings.Contains(hits[0].Snippet, "UNIQUE_TOKEN rollback") ||
			strings.Contains(hits[0].Snippet, `\"`) || strings.Contains(hits[0].Snippet, `"text"`) {
			t.Fatalf("hits=%+v truncated=%v err=%v", hits, truncated, err)
		}
	})

	t.Run("skips tool calls thoughts tool results json keys and bad payloads", func(t *testing.T) {
		s := openTestStore(t)
		seedTranscriptTask(t, s, "01TR02", "t", "")
		appendMessage(t, s, "01TR02", message("assistant",
			map[string]any{"type": "tool_use", "name": "grep", "input": map[string]string{"pattern": "SKIP_TOKEN in tool"}},
			map[string]any{"type": "thinking", "thinking": "SKIP_TOKEN in thought"},
		))
		if _, err := s.AppendEvent(ctx, "01TR02", "tool_result", []byte(`{"output":"SKIP_TOKEN tool result"}`)); err != nil {
			t.Fatal(err)
		}
		if _, err := s.AppendEvent(ctx, "01TR02", "message", []byte(`{"role":"assistant","content":[{"type":"text","text":"BROKEN_TOKEN"),`)); err != nil {
			t.Fatal(err)
		}
		appendMessage(t, s, "01TR02", message("assistant", textBlock("BROKEN_TOKEN is fine here")))

		for q, want := range map[string]int{"SKIP_TOKEN": 0, "text": 0, "BROKEN_TOKEN": 1} {
			if hits := searchAll(t, s, q); len(hits) != want {
				t.Fatalf("%q: hits=%+v want %d", q, hits, want)
			}
		}
	})

	t.Run("case-folding utf8 escaped json literal percent and whitespace snippets", func(t *testing.T) {
		s := openTestStore(t)
		seedTranscriptTask(t, s, "01TR03", "t", "")
		appendMessage(t, s, "01TR03", message("assistant", textBlock("Deploy 上线 完成，记得检查 50% 的流量")))
		appendMessage(t, s, "01TR03", message("user", textBlock(`use "quoted" and <tag> here`)))
		appendMessage(t, s, "01TR03", `{"role":"assistant","content":[{"type":"text","text":"`+strings.Repeat("x", 200)+`    needle"}]}`)

		for _, q := range []string{"deploy", "DEPLOY", "上线", "50%", `"quoted"`, "<tag>", "    needle"} {
			if hits := searchAll(t, s, q); len(hits) != 1 {
				t.Fatalf("%q: hits=%+v", q, hits)
			}
		}
		if hits := searchAll(t, s, "5%0"); len(hits) != 0 {
			t.Fatalf("wildcard match: %+v", hits)
		}
	})

	t.Run("scope task filter truncation and blank query error", func(t *testing.T) {
		s := openTestStore(t)
		seedTranscriptTask(t, s, "01TR04", "mine", "user-a")
		seedTranscriptTask(t, s, "01TR05", "theirs", "user-b")
		appendMessage(t, s, "01TR04", message("user", textBlock("SCOPE_TOKEN mine")))
		appendMessage(t, s, "01TR05", message("user", textBlock("SCOPE_TOKEN theirs")))
		for range 4 {
			appendMessage(t, s, "01TR04", message("user", textBlock("MANY_TOKEN")))
		}

		for _, tc := range []struct {
			name   string
			opts   TranscriptSearchOpts
			wantID string
			wantN  int
		}{
			{"all", TranscriptSearchOpts{Scope: TaskScope{All: true}, Query: "SCOPE_TOKEN"}, "", 2},
			{"owner", TranscriptSearchOpts{Scope: TaskScope{OwnerUserID: "user-a"}, Query: "SCOPE_TOKEN"}, "01TR04", 1},
			{"empty scope", TranscriptSearchOpts{Scope: TaskScope{}, Query: "SCOPE_TOKEN"}, "", 0},
			{"task filter", TranscriptSearchOpts{Scope: TaskScope{All: true}, Query: "SCOPE_TOKEN", TaskID: "01TR05"}, "01TR05", 1},
		} {
			hits, _, err := s.SearchTranscript(ctx, tc.opts)
			if err != nil || len(hits) != tc.wantN || (tc.wantID != "" && hits[0].TaskID != tc.wantID) {
				t.Fatalf("%s: hits=%+v err=%v", tc.name, hits, err)
			}
		}
		if hits, trunc, err := s.SearchTranscript(ctx, TranscriptSearchOpts{Scope: TaskScope{All: true}, Query: "MANY_TOKEN", Limit: 3}); err != nil || len(hits) != 3 || !trunc {
			t.Fatalf("truncation = (%d, %v, %v)", len(hits), trunc, err)
		}
		if _, _, err := s.SearchTranscript(ctx, TranscriptSearchOpts{Scope: TaskScope{All: true}, Query: "   "}); err == nil {
			t.Fatal("blank query accepted")
		}
	})
}
