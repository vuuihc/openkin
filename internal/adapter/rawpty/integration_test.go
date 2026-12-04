package rawpty_test

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/rawpty"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func openRawptyEngine(t *testing.T) *task.Engine {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	eng := task.NewEngineFromAdapters(st, map[string]adapter.Adapter{"rawpty": rawpty.New()}, task.NewBus(), 4)
	t.Cleanup(eng.Close)
	_ = eng.Recover(context.Background())
	return eng
}

func waitUntil(t *testing.T, eng *task.Engine, id string, match func(store.Task) bool) store.Task {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	var cur store.Task
	for time.Now().Before(deadline) {
		var err error
		cur, err = eng.Get(context.Background(), id)
		if err != nil {
			t.Fatal(err)
		}
		if match(cur) {
			return cur
		}
		time.Sleep(15 * time.Millisecond)
	}
	evs, _ := eng.Events(context.Background(), id, 0)
	t.Fatalf("timeout waiting for task %s; status=%s events=%v", id, cur.Status, evs)
	return cur
}

func TestRawptyRunAndCancel(t *testing.T) {
	eng := openRawptyEngine(t)

	created, err := eng.Create(context.Background(), task.CreateRequest{
		Agent: "rawpty", Cwd: t.TempDir(), Prompt: `printf 'kin-rawpty-ok\n'; exit 0`,
	})
	if err != nil {
		t.Fatal(err)
	}
	final := waitUntil(t, eng, created.ID, func(tk store.Task) bool {
		return tk.Status == task.StatusSucceeded || tk.Status == task.StatusFailed || tk.Status == task.StatusCanceled
	})
	if final.Status != task.StatusSucceeded || final.ExitCode == nil || *final.ExitCode != 0 || final.CostUSD != nil {
		t.Fatalf("final=%+v", final)
	}
	evs, err := eng.Events(context.Background(), created.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	var sawResult bool
	for _, e := range evs {
		if e.Type == "raw_output" {
			out.Write(e.Payload)
		} else if e.Type == "result" {
			sawResult = true
		}
	}
	if !sawResult || !strings.Contains(out.String(), "kin-rawpty-ok") {
		t.Fatalf("sawResult=%v out=%s", sawResult, out.String())
	}

	c2, err := eng.Create(context.Background(), task.CreateRequest{
		Agent: "rawpty", Cwd: t.TempDir(), Prompt: `sleep 30`,
	})
	if err != nil {
		t.Fatal(err)
	}
	waitUntil(t, eng, c2.ID, func(tk store.Task) bool { return tk.Status == task.StatusRunning })
	if _, err := eng.Cancel(context.Background(), c2.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, eng, c2.ID, func(tk store.Task) bool { return tk.Status == task.StatusCanceled })
}
