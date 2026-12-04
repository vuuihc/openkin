package codex_test

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/codex"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func TestFakeCodexIntegration(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake agent")
	}
	bin := filepath.Join(t.TempDir(), "fake-codex")
	script := "#!/bin/sh\ncat <<'EOF'\n" +
		`{"type":"thread.started","thread_id":"fake-thread-42"}` + "\n" +
		`{"type":"turn.started"}` + "\n" +
		`{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"Looks good."}}` + "\n" +
		`{"type":"item.started","item":{"id":"item_2","type":"command_execution","command":"bash -lc echo hi","aggregated_output":"","exit_code":null,"status":"in_progress"}}` + "\n" +
		`{"type":"item.completed","item":{"id":"item_2","type":"command_execution","command":"bash -lc echo hi","aggregated_output":"hi\n","exit_code":0,"status":"completed"}}` + "\n" +
		`{"type":"turn.completed","usage":{"input_tokens":1000,"cached_input_tokens":0,"output_tokens":50,"reasoning_output_tokens":0}}` + "\nEOF\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.SetSetting(context.Background(), store.KeyPriceTable, store.DefaultPriceTableJSON); err != nil {
		t.Fatal(err)
	}

	eng := task.NewEngineFromAdapters(st, map[string]adapter.Adapter{"codex": &codex.Adapter{Binary: bin}}, task.NewBus(), 4)
	defer eng.Close()
	if err := eng.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}

	model := codex.DefaultModel
	created, err := eng.Create(context.Background(), task.CreateRequest{
		Agent: "codex", Cwd: t.TempDir(), Prompt: "summarize this repo", Model: &model,
	})
	if err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(5 * time.Second)
	var final store.Task
	for time.Now().Before(deadline) {
		final, err = eng.Get(context.Background(), created.ID)
		if err != nil {
			t.Fatal(err)
		}
		if final.Status == task.StatusSucceeded || final.Status == task.StatusFailed {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	wantCost := 1000.0/1e6*1.25 + 50.0/1e6*10.0
	if final.Status != task.StatusSucceeded || final.SessionRef == nil || *final.SessionRef == "" ||
		final.TokensIn != 1000 || final.TokensOut != 50 || final.CostUSD == nil || math.Abs(*final.CostUSD-wantCost) > 1e-9 {
		t.Fatalf("final=%+v wantCost=%v", final, wantCost)
	}

	evs, err := eng.Events(context.Background(), created.ID, 0)
	if err != nil {
		t.Fatal(err)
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
}
