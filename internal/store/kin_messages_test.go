package store

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestKinMessagesAndEventSearch(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	task := seedTask(t, s, "01KINMSG01", func(tk *Task) { tk.Agent, tk.Status = "kin", "queued" })

	tc, _ := json.Marshal([]map[string]any{{"id": "c1", "type": "function", "function": map[string]string{"name": "bash", "arguments": `{"command":"ls"}`}}})
	msgs := []KinMessage{
		{Role: "user", Content: "list files"},
		{Role: "assistant", ToolCalls: tc},
		{Role: "tool", Name: "bash", ToolCallID: "c1", Content: "bash [ok] $ ls\nmain.go"},
		{Role: "assistant", Content: "done"},
	}
	if err := s.ReplaceKinMessages(ctx, task.ID, msgs); err != nil {
		t.Fatal(err)
	}
	if got, err := s.LoadKinMessages(ctx, task.ID); err != nil || len(got) != 4 ||
		got[2].Name != "bash" || got[2].ToolCallID != "c1" || len(got[1].ToolCalls) == 0 {
		t.Fatalf("loaded = %+v, err=%v", got, err)
	}
	if err := s.ClearKinMessages(ctx, task.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := s.LoadKinMessages(ctx, task.ID); err != nil || len(got) != 0 {
		t.Fatalf("cleared = %+v, err=%v", got, err)
	}

	if _, err := s.AppendEvent(ctx, task.ID, "message", []byte(`{"role":"user","text":"hello UNIQUE_TOKEN_XYZ"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AppendEvent(ctx, task.ID, "tool_result", []byte(`{"output":"other stuff"}`)); err != nil {
		t.Fatal(err)
	}
	if hits, err := s.SearchEvents(ctx, task.ID, "UNIQUE_TOKEN_XYZ", 10); err != nil || len(hits) != 1 || hits[0].Type != "message" || hits[0].Snippet == "" {
		t.Fatalf("SearchEvents = %+v, err=%v", hits, err)
	}
}

func TestSearchHelpersUTF8Safety(t *testing.T) {
	payload := strings.Repeat("你好世界", 50)
	if snip := snippetAround(payload, "世界", 40); strings.Contains(snip, "\uFFFD") || !strings.Contains(snip, "世界") {
		t.Fatalf("match snippet = %q", snip)
	}
	if snip := snippetAround(payload, "nomatch-xyz", 25); strings.Contains(snip, "\uFFFD") {
		t.Fatalf("no-match snippet = %q", snip)
	}
	if got := trimSearch(strings.Repeat("测", 100)); strings.Contains(got, "\uFFFD") || len(got) > 120 {
		t.Fatalf("trimSearch = %q (len=%d)", got, len(got))
	}
}
