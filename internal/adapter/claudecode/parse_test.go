package claudecode

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/adaptertest"
)

func payloadOf(t *testing.T, ev adapter.Event) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(ev.Payload, &m); err != nil {
		t.Fatalf("payload %s: %v", ev.Payload, err)
	}
	return m
}

func eventTypes(events []adapter.Event) []string {
	out := make([]string, len(events))
	for i, ev := range events {
		out[i] = ev.Type
	}
	return out
}

func TestParseLineGolden(t *testing.T) {
	entries, err := os.ReadDir("testdata")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".input") {
			continue
		}
		base := strings.TrimSuffix(e.Name(), ".input")
		t.Run(base, func(t *testing.T) {
			inBytes, err := os.ReadFile(filepath.Join("testdata", e.Name()))
			if err != nil {
				t.Fatal(err)
			}
			wantBytes, err := os.ReadFile(filepath.Join("testdata", base+".golden"))
			if err != nil {
				t.Fatal(err)
			}
			type goldenEv struct {
				Type    string `json:"type"`
				Payload any    `json:"payload"`
			}
			var got []goldenEv
			var canonical []adapter.Event
			for _, line := range strings.Split(string(inBytes), "\n") {
				line = strings.TrimRight(line, "\r")
				if line == "" {
					continue
				}
				parsed := ParseLine(line)
				canonical = append(canonical, parsed...)
				for _, ev := range parsed {
					p := payloadOf(t, ev)
					delete(p, "raw")
					got = append(got, goldenEv{Type: ev.Type, Payload: p})
				}
			}
			adaptertest.AssertEvents(t, canonical)
			gotJSON, err := json.MarshalIndent(got, "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			gotJSON = append(gotJSON, '\n')
			if string(gotJSON) != string(wantBytes) {
				t.Errorf("mismatch for %s\n=== got ===\n%s\n=== want ===\n%s", base, gotJSON, wantBytes)
			}
		})
	}
}

func TestParseToolResultsAndMalformed(t *testing.T) {
	for _, in := range []string{"", "not json", `{}`, `{"type":123}`, `{"type":"unknown_xyz","foo":true}`, `{"type":"assistant"}`, `{"type":"stream_event","event":null}`} {
		_ = ParseLine(in)
	}

	evs := append(
		ParseLine(`{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_01","name":"Read","input":{"file_path":"/tmp/repo/README.md"}}]}}`),
		ParseLine(`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_01","content":"# Kin\n"}]}}`)...,
	)
	if strings.Join(eventTypes(evs), ",") != "tool_use,tool_result" || payloadOf(t, evs[0])["tool_use_id"] != "toolu_01" {
		t.Fatalf("paired events=%v", eventTypes(evs))
	}
	res := payloadOf(t, evs[1])
	if res["tool_use_id"] != "toolu_01" || res["ok"] != true || res["output"] != "# Kin\n" || res["role"] != nil || res["input"] != nil {
		t.Fatalf("paired result=%v", res)
	}

	long := strings.Repeat("x", 64*1024+100)
	for _, tc := range []struct {
		name, line string
		wantTypes  string
		check      func(*testing.T, []adapter.Event)
	}{
		{
			"error tool_result",
			`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_02","is_error":true,"content":"boom"}]}}`,
			"tool_result",
			func(t *testing.T, evs []adapter.Event) {
				if p := payloadOf(t, evs[0]); p["ok"] != false || p["output"] != "boom" {
					t.Fatalf("payload=%v", p)
				}
			},
		},
		{
			"text and tool_result split",
			`{"type":"user","message":{"role":"user","content":[{"type":"text","text":"done"},{"type":"tool_result","tool_use_id":"toolu_03","content":"ok"}]}}`,
			"tool_result,message",
			func(t *testing.T, evs []adapter.Event) {
				if payloadOf(t, evs[0])["tool_use_id"] != "toolu_03" || !strings.Contains(string(evs[1].Payload), `"done"`) {
					t.Fatalf("evs=%s / %s", evs[0].Payload, evs[1].Payload)
				}
			},
		},
		{
			"tool_result only omits empty message",
			`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_04","content":"ok"},{"type":"tool_result","tool_use_id":"toolu_05","content":"ok"}]}}`,
			"tool_result,tool_result",
			nil,
		},
		{
			"array content",
			`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_06","content":[{"type":"text","text":"a"},{"type":"image","source":{"data":"AAAA"}},{"type":"text","text":"b"}]}]}}`,
			"tool_result",
			func(t *testing.T, evs []adapter.Event) {
				if p := payloadOf(t, evs[0]); p["output"] != "a\nb" {
					t.Fatalf("output=%q", p["output"])
				}
			},
		},
		{
			"output truncated at 64 KiB",
			`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_07","content":"` + long + `"}]}}`,
			"tool_result",
			func(t *testing.T, evs []adapter.Event) {
				out, _ := payloadOf(t, evs[0])["output"].(string)
				if len(out) > 64*1024+len("…") || !strings.HasSuffix(out, "…") {
					t.Fatalf("len=%d", len(out))
				}
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := ParseLine(tc.line)
			if strings.Join(eventTypes(got), ",") != tc.wantTypes {
				t.Fatalf("types=%v want %s", eventTypes(got), tc.wantTypes)
			}
			if tc.check != nil {
				tc.check(t, got)
			}
		})
	}
}

func TestParseRateLimitsAndCompaction(t *testing.T) {
	if got := ParseLine(`{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1710000000,"window":"5h"}}`); len(got) != 0 {
		t.Fatalf("allowed got=%v", got)
	}
	rl := ParseLine(`{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1710000000,"window":"5h"},"message":"limit"}`)
	if len(rl) != 1 || rl[0].Type != "error" || payloadOf(t, rl[0])["kind"] != "rate_limited" || int64(payloadOf(t, rl[0])["reset_at"].(float64)) != 1710000000 {
		t.Fatalf("rate_limit=%v", rl)
	}

	for _, rec := range []string{
		`{"type":"user","isMeta":true,"message":{"role":"user","content":"x"},"uuid":"u1","sessionId":"s1"}`,
		`{"type":"user","isSidechain":true,"message":{"role":"user","content":"x"},"uuid":"u2","sessionId":"s1"}`,
		`{"type":"assistant","isSynthetic":true,"message":{"role":"assistant","content":"x"},"uuid":"u3","sessionId":"s1"}`,
		`{"type":"user","userType":"internal","message":{"role":"user","content":"x"},"uuid":"u4","sessionId":"s1"}`,
		`{"type":"user","isSummary":true,"message":{"role":"user","content":"x"},"uuid":"u5","sessionId":"s1"}`,
	} {
		if got := ParseLine(rec); len(got) != 0 {
			t.Fatalf("internal record leaked: %s -> %v", rec, eventTypes(got))
		}
	}

	quoted := "This session is being continued from a previous conversation that ran out of context — that is what the screen said."
	ordLine, _ := json.Marshal(map[string]any{"type": "user", "userType": "external", "message": map[string]any{"role": "user", "content": quoted}, "uuid": "u6", "sessionId": "s2"})
	ord := ParseLine(string(ordLine))
	if len(ord) != 1 || ord[0].Type != "message" || payloadOf(t, ord[0])["role"] != "user" || payloadOf(t, ord[0])["content"] != quoted {
		t.Fatalf("ordinary quoted=%v", ord)
	}

	boundary := `{"type":"system","subtype":"compact_boundary","content":"Conversation compacted"}`
	alone := ParseLine(boundary)
	if len(alone) != 1 || alone[0].Type != "notice" || payloadOf(t, alone[0])["code"] != "context_compacted" ||
		payloadOf(t, alone[0])["status"] == "completed" || payloadOf(t, alone[0])["compaction_id"] != nil {
		t.Fatalf("boundary alone=%v", alone)
	}

	summary := "This session is being continued from a previous conversation that ran out of context.\n" + strings.Repeat("A line of the folded summary.\n", 700)
	sumLine, _ := json.Marshal(map[string]any{
		"type": "user", "isCompactSummary": true, "isSidechain": false, "isVisibleInTranscriptOnly": true, "userType": "external",
		"message": map[string]any{"role": "user", "content": summary}, "uuid": "uuid-compact-1", "sessionId": "session-compact-1",
	})
	both := append(ParseLine(boundary), ParseLine(string(sumLine))...)
	if strings.Join(eventTypes(both), ",") != "notice,notice" {
		t.Fatalf("both=%v", eventTypes(both))
	}
	settled := payloadOf(t, both[1])
	if settled["code"] != "context_compacted" || settled["status"] != "completed" || settled["compaction_id"] != "uuid-compact-1" || settled["message"] != summary {
		t.Fatalf("settled=%v", settled)
	}
}
