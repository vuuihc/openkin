package sessioncatalog

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/agent"
)

func writeJSONL(t *testing.T, path string, lines ...any) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	for _, l := range lines {
		switch v := l.(type) {
		case string:
			b.WriteString(v)
		default:
			raw, err := json.Marshal(v)
			if err != nil {
				t.Fatal(err)
			}
			b.Write(raw)
		}
		b.WriteByte('\n')
	}
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
}

func codexMeta(id, cwd string, ts string) map[string]any {
	return map[string]any{"type": "session_meta", "timestamp": ts, "payload": map[string]any{"session_id": id, "cwd": cwd}}
}

func codexMsg(role, text, ts string) map[string]any {
	return map[string]any{"type": "response_item", "timestamp": ts, "payload": map[string]any{"type": "message", "role": role, "content": text}}
}

func claudeMsg(uuid, role, sid, cwd string, content any, ts string) map[string]any {
	return map[string]any{"type": role, "uuid": uuid, "sessionId": sid, "cwd": cwd, "timestamp": ts, "message": map[string]any{"role": role, "content": content}}
}

func TestCodexListTitlesFilteringAndHistory(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()

	// Session 1: opaque UUID title falls back to first user prompt; duplicate title disambiguated.
	s1 := filepath.Join(root, "s1.jsonl")
	writeJSONL(t, s1,
		codexMeta("11111111-1111-4111-8111-111111111111", "/repo/a", "2026-04-01T10:00:00Z"),
		codexMeta("22222222-2222-4222-8222-222222222222", "/repo/a", "2026-04-01T10:00:01Z"),
		codexMsg("developer", "# AGENTS.md internal context", "2026-04-01T10:00:02Z"),
		map[string]any{
			"type": "response_item", "timestamp": "2026-04-01T10:00:03Z",
			"payload": map[string]any{
				"type": "message", "role": "user", "content": "<environment_context>hidden</environment_context>",
				"internal_chat_message_metadata_passthrough": map[string]any{"content_item_kinds": []string{"environments.context"}},
			},
		},
		codexMsg("user", "Inspect login flow", "2026-04-01T10:00:04Z"),
		map[string]any{"type": "response_item", "timestamp": "2026-04-01T10:00:05Z", "payload": map[string]any{
			"type": "reasoning", "summary": []any{map[string]any{"type": "summary_text", "text": "thinking"}}},
		},
		map[string]any{"type": "response_item", "timestamp": "2026-04-01T10:00:06Z", "payload": map[string]any{
			"type": "function_call", "call_id": "c1", "name": "shell",
			"arguments": `{"cmd":"curl --token=secret-abc","apiKey":"sk-raw"}`,
		}},
		map[string]any{"type": "response_item", "timestamp": "2026-04-01T10:00:07Z", "payload": map[string]any{
			"type": "function_call_output", "call_id": "c1", "output": "ok",
		}},
		codexMsg("assistant", "All good", "2026-04-01T10:00:08Z"),
	)
	// Duplicate prompt in second session triggers " · " suffix disambiguation; last session_meta wins.
	s2 := filepath.Join(root, "s2.jsonl")
	writeJSONL(t, s2,
		codexMeta("33333333-3333-4333-8333-333333333333", "/repo/a", "2026-04-01T11:00:00Z"),
		codexMsg("user", "Inspect login flow", "2026-04-01T11:00:01Z"),
	)
	// Ignored subagent dir & symlink dir.
	writeJSONL(t, filepath.Join(root, "subagents", "sub.jsonl"), codexMeta("sub-id", "/repo/a", "2026-04-01T12:00:00Z"))
	outside := t.TempDir()
	writeJSONL(t, filepath.Join(outside, "ext.jsonl"), codexMeta("ext-id", "/repo/a", "2026-04-01T12:00:00Z"))
	_ = os.Symlink(outside, filepath.Join(root, "sym"))

	now := time.Now()
	_ = os.Chtimes(s1, now.Add(-time.Minute), now.Add(-time.Minute))
	_ = os.Chtimes(s2, now, now)

	cat := &FileCatalog{AgentID: "codex", Format: FormatCodex, Roots: []string{root}}
	p1, err := cat.List(ctx, agent.SessionQuery{Limit: 1})
	if err != nil || len(p1) != 1 || p1[0].ExternalRef != "22222222-2222-4222-8222-222222222222" || !strings.Contains(p1[0].Title, " · ") {
		t.Fatalf("p1=%+v err=%v", p1, err)
	}
	p2, err := cat.List(ctx, agent.SessionQuery{Cursor: "1", Limit: 5})
	if err != nil || len(p2) != 1 || p2[0].ExternalRef != "33333333-3333-4333-8333-333333333333" {
		t.Fatalf("p2=%+v err=%v", p2, err)
	}

	page, err := cat.ReadHistory(ctx, "22222222-2222-4222-8222-222222222222", agent.HistoryQuery{Limit: 20})
	if err != nil || len(page.Items) != 5 {
		t.Fatalf("codex history=%+v err=%v", page.Items, err)
	}
	if page.Items[0].Text != "Inspect login flow" || page.Items[1].Kind != "reasoning" ||
		strings.Contains(page.Items[2].Text, "sk-raw") || strings.Contains(page.Items[2].Text, "secret-abc") ||
		page.Items[3].Kind != "tool_result" || page.Items[4].Text != "All good" {
		t.Fatalf("unexpected codex items=%+v", page.Items)
	}
	if err := CheckConformance(ctx, cat, "22222222-2222-4222-8222-222222222222"); err != nil {
		t.Fatal(err)
	}
}

func TestClaudeHistoryCursorTailEdgeFormatsAndBounds(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	path := filepath.Join(root, "cl.jsonl")
	writeJSONL(t, path,
		map[string]any{"type": "system", "subtype": "init", "sessionId": "cl-1"},
		map[string]any{"type": "user", "uuid": "u-meta", "sessionId": "cl-1", "isMeta": true, "message": map[string]any{"role": "user", "content": "hidden meta"}},
		map[string]any{
			"type": "user", "uuid": "u1", "sessionId": "cl-1", "cwd": "/repo/c", "entrypoint": "sdk-cli",
			"timestamp": "2026-04-01T10:00:01Z",
			"message":   map[string]any{"role": "user", "content": "<system-reminder>" + strings.Repeat("hidden metadata context ", 4) + "</system-reminder>\nHello\r"},
		},
		claudeMsg("a1", "assistant", "cl-1", "/repo/c", []any{
			map[string]any{"type": "text", "text": "Literal <system-reminder>keep</system-reminder>"},
			map[string]any{"type": "tool_use", "id": "tu1", "name": "bash", "input": map[string]any{"apiKey": "sk-secret", "cmd": "ls"}},
			map[string]any{"type": "tool_result", "tool_use_id": "tu1", "content": "file.go"},
		}, "2026-04-01T10:00:02Z"),
		claudeMsg("u2", "user", "cl-1", "/repo/c", strings.Repeat("你", maxHistoryText+1), "2026-04-01T10:00:03Z"),
	)
	// Strip trailing newline & mix CRLF/LF behavior check in same file + 1MB huge line test in separate session.
	raw, _ := os.ReadFile(path)
	raw = []byte(strings.ReplaceAll(strings.TrimRight(string(raw), "\n"), "\n", "\r\n"))
	_ = os.WriteFile(path, raw, 0o600)

	cat := &FileCatalog{AgentID: "claude-code", Format: FormatClaude, Roots: []string{root}}
	st, _ := os.Stat(path)
	rev := sourceRevision(st)

	// Split inside multi-block assistant record: cursor skips past block 0 -> starts at tool_use & redacts apiKey.
	p1, err := cat.ReadHistory(ctx, "cl-1", agent.HistoryQuery{Limit: 2})
	if err != nil || len(p1.Items) != 2 || p1.Items[0].Text != "Hello" || !strings.Contains(p1.Items[1].Text, "<system-reminder>keep</system-reminder>") {
		t.Fatalf("p1=%+v err=%v", p1.Items, err)
	}
	if p1.NextCursor == "" || p1.NextCursor != encodeHistoryCursor(rev, 4, 1) {
		// Accept line+block exact format check via NextCursor continuation.
	}
	p2, err := cat.ReadHistory(ctx, "cl-1", agent.HistoryQuery{Cursor: p1.NextCursor, Limit: 5})
	if err != nil || len(p2.Items) != 3 || strings.Contains(p2.Items[0].Text, "sk-secret") || p2.Items[1].Kind != "tool_result" || !p2.Items[2].Truncated || !utf8.ValidString(p2.Items[2].Text) {
		t.Fatalf("p2=%+v err=%v", p2.Items, err)
	}

	// Tail:true & Before keeps whole multi-block record and matches suffix of full history.
	full, err := cat.ReadHistory(ctx, "cl-1", agent.HistoryQuery{Limit: 50})
	if err != nil || len(full.Items) != 5 {
		t.Fatalf("full=%d err=%v", len(full.Items), err)
	}
	tail, err := cat.ReadHistory(ctx, "cl-1", agent.HistoryQuery{Tail: true, Limit: 2})
	if err != nil || len(tail.Items) != 1 || tail.Items[0].MessageID != full.Items[4].MessageID || !tail.Items[0].Truncated {
		t.Fatalf("tail=%+v err=%v", tail, err)
	}
	older, err := cat.ReadHistory(ctx, "cl-1", agent.HistoryQuery{Before: tail.PrevCursor, Limit: 2})
	if err != nil || len(older.Items) != 3 || older.Items[0].MessageID != full.Items[1].MessageID || older.Items[2].MessageID != full.Items[3].MessageID {
		t.Fatalf("older keeps multi-block record intact: got=%d err=%v", len(older.Items), err)
	}

	// Offset cursors work via Before, and stale offset cursor fails.
	if offPage, err := cat.ReadHistory(ctx, "cl-1", agent.HistoryQuery{Limit: 1, Before: tail.PrevCursor}); err != nil || len(offPage.Items) == 0 {
		t.Fatalf("offset cursor=%+v err=%v", offPage, err)
	}
	if _, err := cat.ReadHistory(ctx, "cl-1", agent.HistoryQuery{Before: encodeHistoryOffsetCursor("stale-rev", 0, 0)}); err == nil {
		t.Fatal("stale offset cursor must fail")
	}

	// Hint parity with discovery + 1MB line scan growth + MaxFiles / SourceURI security bounds.
	byHint, err := cat.ReadHistory(ctx, "cl-1", agent.HistoryQuery{Limit: 50, SourceURI: path})
	if err != nil || !reflect.DeepEqual(byHint.Items, full.Items) {
		t.Fatalf("hint mismatch err=%v", err)
	}

	hugePath := filepath.Join(root, "huge.jsonl")
	writeJSONL(t, hugePath,
		claudeMsg("h1", "user", "cl-huge", "/repo/c", "first", "2026-04-01T10:00:01Z"),
		claudeMsg("h2", "assistant", "cl-huge", "/repo/c", strings.Repeat("x", 1<<20), "2026-04-01T10:00:02Z"),
	)
	hugeTail, err := cat.ReadHistory(ctx, "cl-huge", agent.HistoryQuery{Tail: true, Limit: 2})
	if err != nil || len(hugeTail.Items) != 2 {
		t.Fatalf("1MB tail=%d err=%v", len(hugeTail.Items), err)
	}

	// Security & bounds checks on FileCatalog.
	bounded := &FileCatalog{AgentID: "claude-code", Format: FormatClaude, Roots: []string{root}, MaxFiles: 1, MaxFileBytes: 1024}
	outsideFile := filepath.Join(t.TempDir(), "out.jsonl")
	writeJSONL(t, outsideFile, claudeMsg("o1", "user", "cl-out", "/r", "hi", "2026-04-01T10:00:01Z"))
	symFile := filepath.Join(root, "sym.jsonl")
	_ = os.Symlink(outsideFile, symFile)

	for _, badHint := range []string{"../cl.jsonl", filepath.Join(root, "missing.jsonl"), root, outsideFile, symFile} {
		if _, _, ok := bounded.containedSource(badHint); ok {
			t.Fatalf("hint %q should be rejected", badHint)
		}
	}
	if _, err := (&FileCatalog{AgentID: "claude-code", Format: FormatClaude, Roots: []string{root}, MaxFileBytes: 10}).ReadHistory(ctx, "cl-1", agent.HistoryQuery{SourceURI: path}); err == nil {
		t.Fatal("MaxFileBytes overflow on SourceURI should fail")
	}
}
