package store

import (
	"strings"
	"testing"
)

func TestDefaultPriceTableAndContextWindowRules(t *testing.T) {
	if strings.TrimSpace(DefaultPriceTableJSON) == "" {
		t.Fatal("empty default json")
	}
	if _, err := ParsePriceTable(DefaultPriceTableJSON); err != nil {
		t.Fatal(err)
	}

	pt := DefaultPriceTable()
	for _, model := range []string{
		"gpt-5.1-codex", "grok-4.5", "grok-4", "grok-2", "o4-mini",
		"claude-sonnet-4-5", "claude-opus-4-1", "claude-sonnet-4-20250514", "claude-3-7-sonnet-20250219",
	} {
		if _, ok := pt.lookup(model); !ok {
			t.Fatalf("default table missing %q", model)
		}
	}
	if cost, ok := pt.ComputeCost("grok-4.5", 1_000_000, 1_000_000); !ok || cost < 7.9 || cost > 8.1 {
		t.Fatalf("grok-4.5 cost = %v, ok=%v", cost, ok)
	}
	if _, ok := pt.ComputeCost("xai/grok-4.5", 1000, 0); !ok {
		t.Fatal("prefix lookup failed")
	}

	for model, want := range map[string]int64{
		"claude-opus-4-8": 1_000_000, "claude-sonnet-4-6": 1_000_000, "claude-haiku-4-5": 200_000,
		"gpt-5.1-codex": 400_000, "gpt-5.1-codex-max": 400_000, "gpt-5-codex": 272_000,
		"o4-mini": 200_000, "claude-sonnet-4-5": 200_000, "claude-opus-4-1": 200_000,
		"claude-sonnet-4-20250514": 200_000, "claude-3-7-sonnet-20250219": 200_000,
	} {
		if got, ok := pt.ContextWindow(model); !ok || got != want {
			t.Fatalf("ContextWindow(%q) = (%d, %v), want %d", model, got, ok, want)
		}
	}

	custom := PriceTable{"gpt-x": {In: 1, Out: 2, Ctx: 400_000}, "no-window": {In: 1, Out: 2}}
	for _, id := range []string{"gpt-x", "openai/gpt-x", "GPT-X"} {
		if w, ok := custom.ContextWindow(id); !ok || w != 400_000 {
			t.Fatalf("ContextWindow(%q) = (%d, %v)", id, w, ok)
		}
	}
	var nilTable PriceTable
	for _, miss := range []struct {
		tbl PriceTable
		id  string
	}{{custom, "no-window"}, {custom, "absent"}, {nilTable, "gpt-x"}} {
		if w, ok := miss.tbl.ContextWindow(miss.id); ok || w != 0 {
			t.Fatalf("expected miss for %q: (%d, %v)", miss.id, w, ok)
		}
	}

	if _, err := ParsePriceTable(`{"gpt-x":{"in":1,"out":2,"ctx":-1}}`); err == nil {
		t.Fatal("negative ctx accepted")
	}
	if parsed, err := ParsePriceTable(`{"gpt-x":{"in":1,"out":2}}`); err != nil {
		t.Fatal(err)
	} else if _, ok := parsed.ContextWindow("gpt-x"); ok {
		t.Fatal("entry without ctx reported window")
	}
}
