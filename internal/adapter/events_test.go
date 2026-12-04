package adapter

import (
	"encoding/json"
	"testing"
)

func TestParseStartedAndSessionRef(t *testing.T) {
	for _, tc := range []struct{ name, raw, want string }{
		{"canonical", `{"session_ref":"s-can","model":"m1"}`, "s-can"},
		{"legacy_session_id", `{"session_id":"s-leg","subtype":"init"}`, "s-leg"},
		{"legacy_sessionId", `{"sessionId":"s-camel"}`, "s-camel"},
		{"empty", `{}`, ""},
	} {
		if got, ok := ParseStarted(json.RawMessage(tc.raw)); !ok || got.SessionRef != tc.want {
			t.Fatalf("%s: got=%+v ok=%v want=%q", tc.name, got, ok, tc.want)
		}
	}
	if _, ok := ParseStarted(json.RawMessage(`not-json`)); ok {
		t.Fatal("malformed should fail")
	}
	if got := SessionRefFromEvent(json.RawMessage(`{"session_id":"a"}`)); got != "a" {
		t.Fatalf("got %q", got)
	}
	if got := SessionRefFromEvent(json.RawMessage(`{"session_ref":"b"}`)); got != "b" {
		t.Fatalf("got %q", got)
	}
}

func TestParseResultAndDecodeEvent(t *testing.T) {
	got, ok := ParseResult(json.RawMessage(`{"result":"hello","is_error":false,"session_id":"s1","tokens_in":10,"tokens_out":5,"total_cost_usd":0.01,"cost_usd":0.01}`))
	if !ok || got.Text != "hello" || got.SessionRef != "s1" || got.IsError ||
		got.Usage.TokensIn != 10 || got.Usage.TokensOut != 5 || got.Usage.CostUSD == nil || *got.Usage.CostUSD != 0.01 {
		t.Fatalf("legacy=%+v ok=%v", got, ok)
	}
	got, ok = ParseResult(json.RawMessage(`{"text":"done","is_error":false,"session_ref":"s2","usage":{"tokens_in":3,"tokens_out":4,"model":"gpt"}}`))
	if !ok || got.Text != "done" || got.SessionRef != "s2" || got.Usage.Model != "gpt" || got.Usage.CostUSD != nil {
		t.Fatalf("canonical=%+v ok=%v", got, ok)
	}
	if got, ok = ParseResult(json.RawMessage(`{"result":{"text":"nested-ok"},"is_error":true}`)); !ok || got.Text != "nested-ok" || !got.IsError {
		t.Fatalf("nested=%+v ok=%v", got, ok)
	}
	if _, ok = ParseResult(json.RawMessage(`{`)); ok {
		t.Fatal("malformed should fail")
	}

	ev, err := DecodeEvent(Event{
		Type: "result",
		Payload: json.RawMessage(`{"sessionId":"legacy-session","is_error":true,"message":"context canceled",
			"visibility":{"user":false,"task":true},"source":"codex","provider_id":"openai-primary",
			"prompt_tokens":12,"completion_tokens":3,"cached_tokens":4,"cache_read_reported":true}`),
	})
	if err != nil || ev.SessionRef != "legacy-session" || ev.Result == nil || !ev.Result.IsError ||
		ev.Error == nil || ev.Error.Message != "context canceled" || !ev.Error.Canceled ||
		ev.Visibility == nil || ev.Visibility.User || !ev.Visibility.Task ||
		ev.Usage == nil || *ev.Usage.InputTokens != 12 || *ev.Usage.OutputTokens != 3 || ev.Usage.ProviderID != "openai-primary" {
		t.Fatalf("decoded=%+v err=%v", ev, err)
	}

	msgEv, err := DecodeEvent(Event{Type: "message", Payload: json.RawMessage(`{"role":"assistant","partial":false,"content":[{"type":"text","text":"hello "},{"type":"text","text":"world"}]}`)})
	if err != nil || msgEv.Message == nil || msgEv.Message.Role != "assistant" || msgEv.Message.Text != "hello world" {
		t.Fatalf("msg=%+v err=%v", msgEv, err)
	}

	pref, err := DecodeEvent(Event{Type: "result", Payload: json.RawMessage(`{"is_error":false,"tokens_out":99,"total_cost_usd":9,"usage":{"output_tokens":7,"cost_usd":1}}`)})
	if err != nil || pref.Usage == nil || *pref.Usage.OutputTokens != 7 || *pref.Usage.CostUSD != 1 {
		t.Fatalf("nested usage=%+v err=%v", pref, err)
	}

	for _, bad := range []string{`{}`, `null`, `{"is_error":false,"usage":{"input_tokens":"bad"}}`, `{"is_error":false} trailing`} {
		if _, err := DecodeEvent(Event{Type: "result", Payload: json.RawMessage(bad)}); err == nil {
			t.Fatalf("expected error for %s", bad)
		}
	}
}
