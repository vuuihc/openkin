package acp

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/adaptertest"
)

func mapOne(t *testing.T, update string) adapter.Event {
	t.Helper()
	events := mapUpdate(json.RawMessage(update))
	if len(events) != 1 {
		t.Fatalf("update %s produced %d events, want 1", update, len(events))
	}
	return events[0]
}

func TestStreamedAndUnsupportedContent(t *testing.T) {
	for _, tc := range []struct {
		name, update, role, phase, compactionID string
	}{
		{"user", `{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"hi"}}`, "user", "", ""},
		{"agent", `{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello"},"messageId":"m1"}`, "assistant", "", ""},
		{"thought", `{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"hmm"}}`, messageRoleReasoning, messagePhaseProgress, ""},
		{"compaction", `{"sessionUpdate":"compaction_summary_chunk","compactionId":"cmp-1","content":{"type":"text","text":"summary"}}`, "assistant", messagePhaseCompaction, "cmp-1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ev := mapOne(t, tc.update)
			if ev.Type != "message" {
				t.Fatalf("type=%q", ev.Type)
			}
			p := payloadOf(t, ev)
			phase, _ := p["phase"].(string)
			cid, _ := p["compaction_id"].(string)
			content, _ := p["content"].([]any)
			block, _ := content[0].(map[string]any)
			if p["role"] != tc.role || p["partial"] != true || phase != tc.phase || cid != tc.compactionID ||
				len(content) != 1 || block["type"] != "text" || strings.TrimSpace(block["text"].(string)) == "" {
				t.Fatalf("payload=%v", p)
			}
		})
	}

	for _, u := range []string{
		`{"sessionUpdate":"agent_message_chunk","content":{"type":"image","mimeType":"image/png","data":"aGk="}}`,
		`{"sessionUpdate":"user_message_chunk","content":{"type":"audio","mimeType":"audio/wav","data":"aGk="}}`,
		`{"sessionUpdate":"agent_message_chunk","content":{"type":"resource_link","uri":"file:///tmp/x"}}`,
	} {
		ev := mapOne(t, u)
		p := payloadOf(t, ev)
		if ev.Type != "raw_output" || p["stream"] != rawOutputStreamName || !strings.Contains(p["line"].(string), "sessionUpdate") {
			t.Fatalf("raw fallback=%+v payload=%v", ev.Type, p)
		}
	}
}

func TestToolCallsMapToSteps(t *testing.T) {
	huge := strings.Repeat("x", maxToolOutputBytes+1024)
	for _, tc := range []struct {
		name   string
		update string
		want   []string
		check  func(*testing.T, []adapter.Event)
	}{
		{
			name:   "pending with location",
			update: `{"sessionUpdate":"tool_call","toolCallId":"t1","title":"Read file","kind":"read","status":"pending","rawInput":{"path":"/tmp/x"},"locations":[{"path":"/tmp/x"}]}`,
			want:   []string{"tool_use"},
			check: func(t *testing.T, evs []adapter.Event) {
				p := payloadOf(t, evs[0])
				inp, _ := p["input"].(map[string]any)
				if p["tool_use_id"] != "t1" || p["name"] != "Read file" || p["summary"] != "Read file" || p["path"] != "/tmp/x" || inp["path"] != "/tmp/x" {
					t.Fatalf("payload=%v", p)
				}
			},
		},
		{
			name:   "completed with output",
			update: `{"sessionUpdate":"tool_call","toolCallId":"t1","title":"Run","status":"completed","content":[{"type":"content","content":{"type":"text","text":"exit 0"}}]}`,
			want:   []string{"tool_use", "tool_result"},
			check: func(t *testing.T, evs []adapter.Event) {
				r := payloadOf(t, evs[1])
				if r["output"] != "exit 0" || r["ok"] != true || r["tool_use_id"] != "t1" {
					t.Fatalf("result=%v", r)
				}
			},
		},
		{
			name:   "failed closes as ok=false",
			update: `{"sessionUpdate":"tool_call","toolCallId":"t1","title":"Run","status":"failed","content":[{"type":"content","content":{"type":"text","text":"boom"}}]}`,
			want:   []string{"tool_use", "tool_result"},
			check: func(t *testing.T, evs []adapter.Event) {
				if payloadOf(t, evs[1])["ok"] != false {
					t.Fatalf("result=%v", payloadOf(t, evs[1]))
				}
			},
		},
		{
			name:   "patch closes step without naming",
			update: `{"sessionUpdate":"tool_call_update","toolCallId":"t1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"done"}}]}`,
			want:   []string{"tool_result"},
			check: func(t *testing.T, evs []adapter.Event) {
				p := payloadOf(t, evs[0])
				if _, named := p["name"]; named || p["output"] != "done" || p["ok"] != true {
					t.Fatalf("payload=%v", p)
				}
			},
		},
		{
			name:   "patch progress with title",
			update: `{"sessionUpdate":"tool_call_update","toolCallId":"t1","title":"Run","status":"in_progress"}`,
			want:   []string{"tool_use"},
			check: func(t *testing.T, evs []adapter.Event) {
				if payloadOf(t, evs[0])["status"] != "in_progress" {
					t.Fatalf("payload=%v", payloadOf(t, evs[0]))
				}
			},
		},
		{
			name:   "patch progress without title omits name",
			update: `{"sessionUpdate":"tool_call_update","toolCallId":"t1","status":"in_progress","content":[{"type":"content","content":{"type":"text","text":"half"}}]}`,
			want:   []string{"tool_use"},
			check: func(t *testing.T, evs []adapter.Event) {
				if _, named := payloadOf(t, evs[0])["name"]; named {
					t.Fatalf("unexpected name: %v", payloadOf(t, evs[0]))
				}
			},
		},
		{
			name:   "patch unknown id",
			update: `{"sessionUpdate":"tool_call_update","toolCallId":"t9","status":"pending"}`,
			want:   []string{"tool_use"},
			check: func(t *testing.T, evs []adapter.Event) {
				if payloadOf(t, evs[0])["tool_use_id"] != "t9" {
					t.Fatalf("payload=%v", payloadOf(t, evs[0]))
				}
			},
		},
		{
			name:   "claude toolName overrides title",
			update: `{"sessionUpdate":"tool_call","toolCallId":"t1","title":"Read /tmp/x","kind":"read","status":"pending","_meta":{"claudeCode":{"toolName":"Read"}}}`,
			want:   []string{"tool_use"},
			check: func(t *testing.T, evs []adapter.Event) {
				p := payloadOf(t, evs[0])
				if p["name"] != "Read" || p["summary"] != "Read /tmp/x" {
					t.Fatalf("payload=%v", p)
				}
			},
		},
		{
			name:   "diff rendered as text",
			update: `{"sessionUpdate":"tool_call","toolCallId":"t1","title":"Edit","status":"completed","content":[{"type":"diff","path":"/tmp/x","oldText":"a\n","newText":"b\n"}]}`,
			want:   []string{"tool_use", "tool_result"},
			check: func(t *testing.T, evs []adapter.Event) {
				out, _ := payloadOf(t, evs[1])["output"].(string)
				for _, s := range []string{"--- /tmp/x", "+++ /tmp/x", "a", "b"} {
					if !strings.Contains(out, s) {
						t.Fatalf("diff %q missing %q", out, s)
					}
				}
			},
		},
		{
			name:   "missing toolCallId is raw output",
			update: `{"sessionUpdate":"tool_call","title":"Nameless"}`,
			want:   []string{"raw_output"},
		},
		{
			name:   "output bounded",
			update: `{"sessionUpdate":"tool_call","toolCallId":"t1","title":"Run","status":"completed","content":[{"type":"content","content":{"type":"text","text":"` + huge + `"}}]}`,
			want:   []string{"tool_use", "tool_result"},
			check: func(t *testing.T, evs []adapter.Event) {
				if out, _ := payloadOf(t, evs[1])["output"].(string); len(out) > maxToolOutputBytes+4 {
					t.Fatalf("output len=%d", len(out))
				}
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			evs := mapUpdate(json.RawMessage(tc.update))
			if strings.Join(eventTypesOf(evs), ",") != strings.Join(tc.want, ",") {
				t.Fatalf("types=%v want %v", eventTypesOf(evs), tc.want)
			}
			if tc.check != nil {
				tc.check(t, evs)
			}
		})
	}
}

func TestUsageReportingAndBillingIsolation(t *testing.T) {
	intPtr := func(v int) *int { return &v }
	for _, tc := range []struct {
		name     string
		usage    *promptUsage
		reported bool
	}{
		{"nil", nil, false},
		{"zeroes", &promptUsage{}, false},
		{"cache read", &promptUsage{CachedReadTokens: intPtr(1200)}, true},
		{"cache write", &promptUsage{CachedWriteTokens: intPtr(300)}, true},
		{"reasoning", &promptUsage{ThoughtTokens: intPtr(7)}, true},
		{"tokens", &promptUsage{InputTokens: 11, OutputTokens: 5}, true},
		{"total only", &promptUsage{TotalTokens: 16}, true},
	} {
		t.Run("reported/"+tc.name, func(t *testing.T) {
			p := reportedUsageNotice(tc.usage)
			if !tc.reported {
				if p != nil {
					t.Fatalf("expected nil, got %v", p)
				}
				return
			}
			msg, _ := p["message"].(string)
			for k, v := range p {
				if strings.HasPrefix(k, "reported_") {
					if n, ok := v.(int); !ok || !strings.Contains(msg, strconv.Itoa(n)) {
						t.Fatalf("%s=%v missing in %q", k, v, msg)
					}
				}
			}
		})
	}

	for _, tc := range []struct {
		name, update, wantCurr, wantScope string
		wantAmount                        float64
	}{
		{"occupancy only", `{"sessionUpdate":"usage_update","used":100,"size":1000}`, "", "", 0},
		{"usd", `{"sessionUpdate":"usage_update","used":100,"size":1000,"cost":{"amount":0.25,"currency":"USD"}}`, "USD", "session", 0.25},
		{"cny", `{"sessionUpdate":"usage_update","used":1,"size":10,"cost":{"amount":3,"currency":"CNY"}}`, "CNY", "session", 3},
		{"lowercase usd", `{"sessionUpdate":"usage_update","used":1,"size":10,"cost":{"amount":3,"currency":"usd"}}`, "usd", "session", 3},
		{"negative cost", `{"sessionUpdate":"usage_update","used":1,"size":10,"cost":{"amount":-1,"currency":"USD"}}`, "", "", 0},
	} {
		t.Run("usage_update/"+tc.name, func(t *testing.T) {
			ev := mapOne(t, tc.update)
			if ev.Type != "notice" {
				t.Fatalf("type=%q, want notice", ev.Type)
			}
			adaptertest.AssertEvents(t, []adapter.Event{ev})
			p := payloadOf(t, ev)
			if p["kind"] != updateUsage || p["input_tokens"] != nil || p["source"] != nil || p["cost_usd"] != nil {
				t.Fatalf("unexpected billing/attribution fields: %v", p)
			}
			if tc.wantScope != "" && (p["cost_scope"] != tc.wantScope || p["cost_amount"] != tc.wantAmount || p["cost_currency"] != tc.wantCurr) {
				t.Fatalf("cost fields=%v", p)
			}
			if tc.wantCurr == "CNY" && !strings.Contains(p["message"].(string), "CNY") {
				t.Fatalf("message=%q", p["message"])
			}
		})
	}
}

func TestNoticesPlansCompactionAndUnknowns(t *testing.T) {
	for _, tc := range []struct {
		name, update, wantTitle, wantMsg, wantSeverity string
	}{
		{"commands", `{"sessionUpdate":"available_commands_update","availableCommands":[{"name":"web"}]}`, "available commands", "", ""},
		{"mode", `{"sessionUpdate":"current_mode_update","currentModeId":"code"}`, "mode changed", "", ""},
		{"config", `{"sessionUpdate":"config_option_update","configOptions":[]}`, "settings changed", "", ""},
		{"compaction", `{"sessionUpdate":"compaction_update"}`, "context compacted", "", ""},
		{"agent notice", `{"sessionUpdate":"notice","severity":"error","title":"careful","message":"the disk is full"}`, "careful", "the disk is full", "error"},
		{"agent notice text", `{"sessionUpdate":"notice","severity":"error","text":"nope"}`, "", "nope", "error"},
		{"session info", `{"sessionUpdate":"session_info_update","title":"named by the agent"}`, "", "named by the agent", ""},
	} {
		t.Run("notice/"+tc.name, func(t *testing.T) {
			p := payloadOf(t, mapOne(t, tc.update))
			if tc.wantTitle != "" && p["title"] != tc.wantTitle && p["message"] != tc.wantTitle {
				t.Fatalf("payload=%v", p)
			}
			if tc.wantMsg != "" && p["message"] != tc.wantMsg {
				t.Fatalf("payload=%v", p)
			}
			if sev, _ := p["severity"].(string); sev == "" || (tc.wantSeverity != "" && sev != tc.wantSeverity) {
				t.Fatalf("severity=%q payload=%v", sev, p)
			}
		})
	}

	const summary = "The messages after this summary are the most recent messages from before compaction."
	for _, tc := range []struct{ status, update, summary, sev string }{
		{"in_progress", `{"sessionUpdate":"compaction_update","compactionId":"cmp-1","status":"in_progress"}`, "", "info"},
		{"completed", `{"sessionUpdate":"compaction_update","compactionId":"cmp-1","status":"completed","summary":[{"type":"text","text":"` + summary + `"}]}`, summary, "info"},
		{"failed", `{"sessionUpdate":"compaction_update","compactionId":"cmp-1","status":"failed"}`, "", "error"},
		{"cancelled", `{"sessionUpdate":"compaction_update","compactionId":"cmp-1","status":"cancelled"}`, "", "info"},
	} {
		t.Run("compaction/"+tc.status, func(t *testing.T) {
			p := payloadOf(t, mapOne(t, tc.update))
			msg, _ := p["message"].(string)
			if p["code"] != compactionCode || p["compaction_id"] != "cmp-1" || p["status"] != tc.status ||
				p["title"] != "context compacted" || p["severity"] != tc.sev || msg != tc.summary {
				t.Fatalf("compaction payload=%v", p)
			}
		})
	}

	for _, tc := range []struct {
		update string
		want   int
	}{
		{`{"sessionUpdate":"plan","entries":[{"content":"first","status":"pending","priority":"high"},{"content":"second","status":"completed","priority":"low"}]}`, 2},
		{`{"sessionUpdate":"plan"}`, 0},
	} {
		p := payloadOf(t, mapOne(t, tc.update))
		if entries, ok := p["entries"].([]any); p["replaces"] != true || !ok || len(entries) != tc.want {
			t.Fatalf("plan=%v", p)
		}
	}

	for _, u := range []string{
		`{"sessionUpdate":"a_kind_from_a_newer_agent","whatever":1}`,
		`{"sessionUpdate":""}`,
		`not json`,
		`{"sessionUpdate":"session_info_update"}`,
		`{"sessionUpdate":"notice"}`,
	} {
		if evs := mapUpdate(json.RawMessage(u)); len(evs) != 0 {
			t.Fatalf("update %s produced %v", u, eventTypesOf(evs))
		}
	}
}
