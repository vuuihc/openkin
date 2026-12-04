package task

import (
	"encoding/json"
	"testing"

	"github.com/vuuihc/openkin/internal/store"
)

func TestNormalizeUsage(t *testing.T) {
	zero := 0
	assertOpt := func(name string, got, want *int) {
		t.Helper()
		if (got == nil) != (want == nil) || (got != nil && *got != *want) {
			t.Fatalf("%s=%v want %v", name, got, want)
		}
	}

	for _, tc := range []struct {
		name, agent, model, payload  string
		in, out, reason, read, write *int
		wantStatus, wantSemantics    string
		wantLogical                  int64
		wantEligible                 bool
	}{
		{
			name: "codex inclusive input", agent: "codex", model: "gpt-5.6",
			payload: `{"source":"codex","input_tokens":24763,"output_tokens":122,"reasoning_output_tokens":17,"cache_read_tokens":24448,"cache_read_reported":true,"input_semantics":"total_includes_cache"}`,
			in:      intPtr(24763), out: intPtr(122), reason: intPtr(17), read: intPtr(24448),
			wantStatus: store.CacheStatusReported, wantSemantics: store.InputSemanticsTotalIncludesCache, wantLogical: 24763, wantEligible: true,
		},
		{
			name: "claude uncached input with cache write", agent: "claude-code", model: "claude-sonnet",
			payload: `{"source":"claude-code","input_tokens":100,"output_tokens":25,"cache_read_tokens":800,"cache_write_tokens":100,"cache_read_reported":true,"input_semantics":"uncached_only"}`,
			in:      intPtr(100), out: intPtr(25), read: intPtr(800), write: intPtr(100),
			wantStatus: store.CacheStatusReported, wantSemantics: store.InputSemanticsUncachedOnly, wantLogical: 1000, wantEligible: true,
		},
		{
			name: "kin provider reports zero", agent: "kin", model: "gpt-test",
			payload: `{"source":"kin","prompt_tokens":50,"completion_tokens":5,"cached_tokens":0,"cache_read_reported":true}`,
			in:      intPtr(50), out: intPtr(5), read: &zero,
			wantStatus: store.CacheStatusReported, wantSemantics: store.InputSemanticsTotalIncludesCache, wantLogical: 50, wantEligible: true,
		},
		{
			name: "kin provider omits cache", agent: "kin", model: "gpt-test",
			payload: `{"source":"kin","prompt_tokens":50,"completion_tokens":5,"cached_tokens":0,"cache_read_reported":false}`,
			in:      intPtr(50), out: intPtr(5),
			wantStatus: store.CacheStatusUnknown, wantSemantics: store.InputSemanticsTotalIncludesCache, wantLogical: 50, wantEligible: false,
		},
		{
			name: "unsupported cache", agent: "grok",
			payload: `{"source":"grok","input_tokens":12,"output_tokens":3,"cache_status":"unsupported","input_semantics":"unknown"}`,
			in:      intPtr(12), out: intPtr(3),
			wantStatus: store.CacheStatusUnsupported, wantSemantics: store.InputSemanticsUnknown, wantLogical: 12, wantEligible: false,
		},
		{
			name: "reasoning-only usage", agent: "codex",
			payload: `{"source":"codex","reasoning_output_tokens":7}`,
			reason:  intPtr(7), wantStatus: store.CacheStatusUnknown, wantSemantics: store.InputSemanticsTotalIncludesCache,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec, err := NormalizeUsage(tc.agent, tc.model, json.RawMessage(tc.payload))
			if err != nil {
				t.Fatal(err)
			}
			assertOpt("input", rec.InputTokens, tc.in)
			assertOpt("output", rec.OutputTokens, tc.out)
			assertOpt("reasoning", rec.ReasoningOutputTokens, tc.reason)
			assertOpt("cache_read", rec.CacheReadTokens, tc.read)
			assertOpt("cache_write", rec.CacheWriteTokens, tc.write)
			logical, eligible := UsageLogicalInput(rec)
			if rec.CacheStatus != tc.wantStatus || rec.InputSemantics != tc.wantSemantics || logical != tc.wantLogical || eligible != tc.wantEligible {
				t.Fatalf("got=%+v logical=(%d,%v)", rec, logical, eligible)
			}
		})
	}

	for _, bad := range []string{`not json`, `{"source":"codex","input_tokens":-1}`, `{"source":"codex"}`, `{"source":"kin","cached_tokens":7}`} {
		if _, err := NormalizeUsage("codex", "m", json.RawMessage(bad)); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
}
