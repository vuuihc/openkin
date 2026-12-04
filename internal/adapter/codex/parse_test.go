package codex

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/adaptertest"
)

func TestParseLineGoldenAndEdgeCases(t *testing.T) {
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
					var payload any
					if err := json.Unmarshal(ev.Payload, &payload); err != nil {
						t.Fatalf("payload: %v", err)
					}
					got = append(got, goldenEv{Type: ev.Type, Payload: payload})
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

	for _, in := range []string{"", "not json", `{}`, `{"type":123}`, `{"type":"unknown_xyz","foo":true}`, `{"type":"item.completed"}`, `{"type":"turn.failed","error":null}`, `{"type":"error","message":"Reconnecting... 1/5"}`} {
		_ = ParseLine(in)
	}
	if got := ParseLine(`{"type":"item.completed","item":{"id":"item_0","type":"error","message":"[features].codex_hooks is deprecated. Use [features].hooks instead."}}`); len(got) != 0 {
		t.Fatalf("deprecated hooks notice leaked: %#v", got)
	}
}
