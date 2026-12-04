package claudecode_test

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/claudecode"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func runClaudeTask(t *testing.T, ad *claudecode.Adapter, prompt string) (store.Task, []store.Event) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	eng := task.NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": ad}, task.NewBus(), 4)
	defer eng.Close()
	if err := eng.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	created, err := eng.Create(context.Background(), task.CreateRequest{Agent: "claude-code", Cwd: t.TempDir(), Prompt: prompt})
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		final, err := eng.Get(context.Background(), created.ID)
		if err != nil {
			t.Fatal(err)
		}
		if final.Status == task.StatusSucceeded || final.Status == task.StatusFailed {
			evs, err := eng.Events(context.Background(), created.ID, 0)
			if err != nil {
				t.Fatal(err)
			}
			return final, evs
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("timed out waiting for claude task")
	return store.Task{}, nil
}

func writeFakeScript(t *testing.T, lines string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake agent")
	}
	p := filepath.Join(t.TempDir(), "fake-claude")
	if err := os.WriteFile(p, []byte("#!/bin/sh\ncat <<'EOF'\n"+lines+"EOF\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestFakeClaudeIntegration(t *testing.T) {
	t.Run("basic stream", func(t *testing.T) {
		bin := writeFakeScript(t, `{"type":"system","subtype":"init","session_id":"fake-session-1","cwd":"/tmp"}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi there"}]}}
{"type":"result","subtype":"success","is_error":false,"result":"Hi there","session_id":"fake-session-1","total_cost_usd":0.00123,"usage":{"input_tokens":100,"output_tokens":10}}
`)
		final, evs := runClaudeTask(t, &claudecode.Adapter{Binary: bin}, "hello")
		if final.Status != task.StatusSucceeded || final.CostUSD == nil || *final.CostUSD <= 0 ||
			final.TokensIn == 0 || final.TokensOut == 0 || final.SessionRef == nil || *final.SessionRef == "" {
			t.Fatalf("final=%+v", final)
		}
		var types []string
		for _, e := range evs {
			types = append(types, e.Type)
		}
		for _, want := range []string{"task_started", "message", "result"} {
			if !slices.Contains(types, want) {
				t.Fatalf("missing %s in %v", want, types)
			}
		}
	})

	t.Run("tool result pairing", func(t *testing.T) {
		bin := writeFakeScript(t, `{"type":"system","subtype":"init","session_id":"fake-session-tool","cwd":"/tmp"}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Let me read that."}]}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_fake_01","name":"Read","input":{"file_path":"/tmp/repo/README.md"}}]}}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_fake_01","content":"# Kin\n"}]}}
{"type":"result","subtype":"success","is_error":false,"result":"Done.","session_id":"fake-session-tool","total_cost_usd":0.00123,"usage":{"input_tokens":100,"output_tokens":10}}
`)
		final, evs := runClaudeTask(t, &claudecode.Adapter{Binary: bin}, "read")
		if final.Status != task.StatusSucceeded {
			t.Fatalf("status=%s", final.Status)
		}
		var useID, resID string
		var ok *bool
		for _, e := range evs {
			var p struct {
				ToolUseID string `json:"tool_use_id"`
				OK        *bool  `json:"ok"`
			}
			_ = json.Unmarshal(e.Payload, &p)
			if e.Type == "tool_use" {
				useID = p.ToolUseID
			} else if e.Type == "tool_result" {
				resID, ok = p.ToolUseID, p.OK
			}
		}
		if useID == "" || resID != useID || ok == nil || !*ok {
			t.Fatalf("use=%q res=%q ok=%v", useID, resID, ok)
		}
	})

	t.Run("missing binary fails", func(t *testing.T) {
		final, evs := runClaudeTask(t, &claudecode.Adapter{
			Binary:   "claude-not-installed-xyz",
			LookPath: func(string) (string, error) { return "", exec.ErrNotFound },
		}, "x")
		if final.Status != task.StatusFailed {
			t.Fatalf("status=%s", final.Status)
		}
		found := false
		for _, e := range evs {
			if e.Type == "error" {
				found = true
			}
		}
		if !found {
			t.Fatalf("expected error event in %v", evs)
		}
	})
}
