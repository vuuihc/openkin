package task

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/provider"
	"github.com/vuuihc/openkin/internal/skills"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func TestHappyPath(t *testing.T) {
	e, _ := testEngine(t, 4, &fakeAdapter{events: successEvents()})
	tk := mustCreate(t, e, CreateRequest{Prompt: "say hi"})
	if tk.Status != StatusQueued && tk.Status != StatusRunning && tk.Status != StatusSucceeded {
		t.Fatalf("initial status %s", tk.Status)
	}
	final := waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
	if final.CostUSD == nil || *final.CostUSD != 0.01 {
		t.Fatalf("cost=%v", final.CostUSD)
	}
	if final.TokensIn != 10 || final.TokensOut != 5 {
		t.Fatalf("tokens in=%d out=%d", final.TokensIn, final.TokensOut)
	}
	if final.SessionRef == nil || *final.SessionRef != "s1" {
		t.Fatalf("session_ref=%v", final.SessionRef)
	}
	evs, err := e.Events(context.Background(), tk.ID, 0)
	if err != nil || len(evs) < 3 {
		t.Fatalf("events=%d err=%v", len(evs), err)
	}
	var sawAssistant bool
	for i, ev := range evs {
		if ev.Seq != i+1 {
			t.Fatalf("seq[%d]=%d", i, ev.Seq)
		}
		var m map[string]any
		if ev.Type == "message" && json.Unmarshal(ev.Payload, &m) == nil && (m["role"] == "assistant" || m["speaker"] == "claude-code") {
			if sp, _ := m["speaker"].(string); sp != "" && sp != "claude-code" {
				t.Fatalf("speaker=%v want claude-code", m["speaker"])
			}
			sawAssistant = true
		}
	}
	if !sawAssistant {
		t.Fatal("no assistant message")
	}
}

func TestMalformedResultCannotCompleteSuccessfully(t *testing.T) {
	e, _ := testEngine(t, 1, &fakeAdapter{events: []adapter.Event{
		{Type: "result", Payload: json.RawMessage(`{"is_error":`)},
	}})
	tk := mustCreate(t, e, CreateRequest{Cwd: t.TempDir(), Prompt: "test malformed result"})
	if final := waitStatus(t, e, tk.ID, StatusFailed, 2*time.Second); final.Status != StatusFailed {
		t.Fatalf("status=%q want failed", final.Status)
	}
}

func TestEngineUsageAccounting(t *testing.T) {
	cases := []struct {
		name              string
		events            []adapter.Event
		wantIn, wantOut   int
		wantUsageRecordCt int
	}{
		{
			name: "usage event does not double count result",
			events: []adapter.Event{
				{Type: "usage", Payload: json.RawMessage(`{"source":"codex","input_tokens":100,"output_tokens":10,"cache_read_tokens":80,"cache_read_reported":true,"input_semantics":"total_includes_cache"}`)},
				{Type: "result", Payload: json.RawMessage(`{"tokens_in":100,"tokens_out":10,"is_error":false}`)},
			},
			wantIn: 100, wantOut: 10, wantUsageRecordCt: 1,
		},
		{
			name: "multiple usage events ignore cumulative result",
			events: []adapter.Event{
				{Type: "usage", Payload: json.RawMessage(`{"source":"kin","prompt_tokens":50,"completion_tokens":5,"cached_tokens":20,"cache_read_reported":true}`)},
				{Type: "usage", Payload: json.RawMessage(`{"source":"kin","prompt_tokens":60,"completion_tokens":6,"cached_tokens":30,"cache_read_reported":true}`)},
				{Type: "result", Payload: json.RawMessage(`{"tokens_in":110,"tokens_out":11,"cached_tokens":50,"is_error":false}`)},
			},
			wantIn: 110, wantOut: 11, wantUsageRecordCt: 2,
		},
		{
			name: "result books turn that reported no usage",
			events: []adapter.Event{
				{Type: "result", Payload: json.RawMessage(`{"tokens_in":120,"tokens_out":7,"is_error":false}`)},
			},
			wantIn: 120, wantOut: 7, wantUsageRecordCt: 1,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e, st := testEngine(t, 4, &fakeAdapter{events: tc.events})
			tk := mustCreate(t, e, CreateRequest{Prompt: tc.name})
			final := waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
			if final.TokensIn != tc.wantIn || final.TokensOut != tc.wantOut {
				t.Fatalf("tokens = %d/%d, want %d/%d", final.TokensIn, final.TokensOut, tc.wantIn, tc.wantOut)
			}
			records, err := st.ListUsageRecords(context.Background(), tk.ID)
			if err != nil {
				t.Fatal(err)
			}
			if len(records) != tc.wantUsageRecordCt {
				t.Fatalf("usage records = %d, want %d", len(records), tc.wantUsageRecordCt)
			}
		})
	}
}

func TestEnginePriceTableEstimation(t *testing.T) {
	cases := []struct {
		name      string
		agentID   string
		events    []adapter.Event
		wantIn    int
		wantOut   int
		wantModel string
	}{
		{
			name:    "explicit model estimates missing cost",
			agentID: "claude-code",
			events: []adapter.Event{
				{Type: "usage", Payload: json.RawMessage(`{"source":"kin","model":"gpt-5-codex","prompt_tokens":1000000,"completion_tokens":1000000,"cache_read_reported":false}`)},
				{Type: "result", Payload: json.RawMessage(`{"model":"gpt-5-codex","tokens_in":1000000,"tokens_out":1000000,"is_error":false}`)},
			},
			wantIn: 1_000_000, wantOut: 1_000_000, wantModel: "gpt-5-codex",
		},
		{
			name:    "codex default model used when missing",
			agentID: "codex",
			events: []adapter.Event{
				{Type: "usage", Payload: json.RawMessage(`{"source":"codex","input_tokens":1000000,"output_tokens":0,"input_semantics":"total_includes_cache"}`)},
				{Type: "result", Payload: json.RawMessage(`{"tokens_in":1000000,"tokens_out":0,"is_error":false}`)},
			},
			wantIn: 1_000_000, wantOut: 0, wantModel: "gpt-5-codex",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ad := &fakeAdapter{events: tc.events}
			e, st := testEngineWithAdapters(t, 4, map[string]adapter.Adapter{tc.agentID: ad})
			if err := st.SetSetting(context.Background(), store.KeyPriceTable, store.DefaultPriceTableJSON); err != nil {
				t.Fatal(err)
			}
			tk := mustCreate(t, e, CreateRequest{Agent: tc.agentID, Prompt: tc.name})
			final := waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
			wantCost, ok := store.DefaultPriceTable().ComputeCost(tc.wantModel, tc.wantIn, tc.wantOut)
			if !ok || final.CostUSD == nil || *final.CostUSD < wantCost-0.0001 || *final.CostUSD > wantCost+0.0001 {
				t.Fatalf("cost=%v want %v", final.CostUSD, wantCost)
			}
			records, err := st.ListUsageRecords(context.Background(), tk.ID)
			if err != nil || len(records) != 1 {
				t.Fatalf("records=%+v err=%v", records, err)
			}
			if records[0].CostSource != store.CostSourcePriceTable || records[0].CostUSD == nil {
				t.Fatalf("record=%+v", records[0])
			}
			if records[0].Model == nil || *records[0].Model != tc.wantModel {
				t.Fatalf("model=%v want %s", records[0].Model, tc.wantModel)
			}
		})
	}
}

func TestCancelRunningAndBlockedStart(t *testing.T) {
	ctx := context.Background()
	t.Run("canceling waiting approval denies it via interrupt", func(t *testing.T) {
		e, _ := testEngine(t, 4, longRunningAdapter())
		tk := mustCreate(t, e, CreateRequest{Prompt: "long"})
		waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
		a, err := e.RequestApproval(ctx, CreateApprovalRequest{
			TaskID: tk.ID, Kind: "tool_use",
			Payload: json.RawMessage(`{"tool_name":"Bash","input":{"command":"ls"}}`),
		})
		if err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, tk.ID, StatusWaitingApproval, 2*time.Second)
		if canceled, err := e.Cancel(ctx, tk.ID); err != nil || canceled.Status != StatusCanceled {
			t.Fatalf("cancel=(%+v, %v)", canceled, err)
		}
		denied, err := e.GetApproval(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		if denied.Decision != store.DecisionDenied || denied.DecidedVia == nil || *denied.DecidedVia != "interrupt" {
			t.Fatalf("approval=%+v", denied)
		}
	})

	t.Run("cancel while adapter start is blocked stays canceled", func(t *testing.T) {
		gate := make(chan struct{})
		ad := &fakeAdapter{events: successEvents(), gate: gate}
		e, _ := testEngine(t, 1, ad)
		tk := mustCreate(t, e, CreateRequest{Cwd: t.TempDir(), Prompt: "start slowly"})
		waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
		waitCond(t, 2*time.Second, "adapter start not entered", func() bool { return ad.startCount() > 0 })

		canceled, err := e.Cancel(ctx, tk.ID)
		if err != nil || canceled.Status != StatusCanceled {
			t.Fatalf("cancel=(%+v, %v)", canceled, err)
		}
		close(gate)
		waitCond(t, time.Second, "status check", func() bool {
			got, err := e.Get(ctx, tk.ID)
			return err == nil && got.Status == StatusCanceled
		})
	})

	t.Run("new queue attempt clears stale cancellation", func(t *testing.T) {
		gate := make(chan struct{})
		e, st := testEngine(t, 1, &fakeAdapter{events: successEvents(), gate: gate})
		const id = "01STALECANCEL000000000001"
		insertTask(t, st, store.Task{ID: id, Title: "retry", Cwd: t.TempDir(), Prompt: "continue", Status: StatusQueued})
		e.mu.Lock()
		e.canceled[id] = true
		e.queue = append(e.queue, id)
		e.mu.Unlock()
		e.pump()
		waitStatus(t, e, id, StatusRunning, 2*time.Second)
		e.mu.Lock()
		stale := e.canceled[id]
		e.mu.Unlock()
		if stale {
			t.Fatal("new queue attempt retained stale cancellation")
		}
		close(gate)
		waitStatus(t, e, id, StatusSucceeded, 2*time.Second)
	})
}

func TestRetiredRunCannotOverwriteRunningRetry(t *testing.T) {
	firstRelease, firstResult, secondRelease := make(chan struct{}), make(chan struct{}), make(chan struct{})
	e, st := testEngine(t, 2, overlappingRunAdapter(firstRelease, firstResult, secondRelease))
	entered, releaseWrite := make(chan struct{}), make(chan struct{})
	var once sync.Once
	e.setEventWriter(&hookEventWriter{
		inner: storeEventWriter{st: st},
		onAppend: func(_, typ string, payload json.RawMessage) error {
			if typ == "message" && strings.Contains(string(payload), "old-late-result") {
				once.Do(func() { close(entered); <-releaseWrite })
			}
			return nil
		},
	})
	ctx := context.Background()
	tk := mustCreate(t, e, CreateRequest{Cwd: t.TempDir(), Prompt: "first", WorkspaceMode: workspace.ModeShared})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
	close(firstRelease)
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("old run event did not reach blocked writer")
	}
	cancelErr := make(chan error, 1)
	go func() { _, err := e.Cancel(ctx, tk.ID); cancelErr <- err }()
	select {
	case err := <-cancelErr:
		t.Fatalf("cancel crossed in-flight write: %v", err)
	case <-time.After(40 * time.Millisecond):
	}
	close(releaseWrite)
	if err := <-cancelErr; err != nil {
		t.Fatal(err)
	}
	waitStatus(t, e, tk.ID, StatusCanceled, 2*time.Second)
	restoreFiles := false
	if _, err := e.Retry(ctx, tk.ID, RetryRequest{RestoreFiles: &restoreFiles}); err != nil {
		t.Fatal(err)
	}
	if retried := waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second); retried.EventEpoch != 1 {
		t.Fatalf("retry epoch=%d want 1", retried.EventEpoch)
	}
	close(firstResult)
	time.Sleep(60 * time.Millisecond)
	if still, _ := e.Get(ctx, tk.ID); still.Status != StatusRunning || still.EventEpoch != 1 {
		t.Fatalf("retired run mutated retry: %+v", still)
	}
	for _, ev := range listEvents(t, st, tk.ID) {
		if strings.Contains(string(ev.Payload), "old-late-result") {
			t.Fatalf("retired run leaked into retry epoch: %s", ev.Payload)
		}
	}
	close(secondRelease)
	waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
}

func TestRestartRecovery(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	for _, tc := range []struct{ id, status string }{
		{"01ORPHAN000000000000000001", StatusQueued},
		{"01ORPHAN000000000000000002", StatusRunning},
	} {
		insertTask(t, st, store.Task{ID: tc.id, Status: tc.status})
	}
	e := NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": &fakeAdapter{events: successEvents()}}, NewBus(), 4)
	t.Cleanup(e.Close)
	if err := e.Recover(ctx); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"01ORPHAN000000000000000001", "01ORPHAN000000000000000002"} {
		tk, err := e.Get(ctx, id)
		if err != nil || tk.Status != StatusFailed {
			t.Fatalf("%s status=%s err=%v", id, tk.Status, err)
		}
		evs := listEvents(t, st, id)
		var p map[string]string
		if len(evs) != 1 || evs[0].Type != "error" || json.Unmarshal(evs[0].Payload, &p) != nil || p["message"] != "daemon restarted" {
			t.Fatalf("events=%+v", evs)
		}
	}
}

func TestQueueBeyondConcurrency(t *testing.T) {
	gate := make(chan struct{})
	ad := &fakeAdapter{events: successEvents(), gate: gate}
	e, _ := testEngine(t, 4, ad)
	ctx := context.Background()

	var ids []string
	for range 6 {
		ids = append(ids, mustCreate(t, e, CreateRequest{Prompt: "p"}).ID)
	}
	waitCond(t, 2*time.Second, "expected 4 running and 2 queued", func() bool {
		var running, queued int
		for _, id := range ids {
			tk, _ := e.Get(ctx, id)
			switch tk.Status {
			case StatusRunning:
				running++
			case StatusQueued:
				queued++
			}
		}
		return running == 4 && queued == 2
	})
	close(gate)
	for _, id := range ids {
		waitStatus(t, e, id, StatusSucceeded, 3*time.Second)
	}
	if ad.startCount() != 6 {
		t.Fatalf("started=%d want 6", ad.startCount())
	}
}

func TestEventsPersistedBeforeBroadcast(t *testing.T) {
	e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
	sub := e.Bus().Subscribe()
	defer e.Bus().Unsubscribe(sub)

	tk := mustCreate(t, e, CreateRequest{Prompt: "hi"})
	waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)

	var checked int
	for {
		select {
		case msg := <-sub:
			if ev, ok := msg.Data.(store.Event); msg.Kind == "event" && ok && ev.TaskID == tk.ID {
				stored, err := st.ListEvents(context.Background(), tk.ID, ev.Seq-1)
				if err != nil || len(stored) == 0 || stored[0].Seq != ev.Seq {
					t.Fatalf("broadcast event seq %d not yet persisted (stored=%+v err=%v)", ev.Seq, stored, err)
				}
				checked++
			}
		default:
			if checked < 3 {
				t.Fatalf("checked only %d broadcast events", checked)
			}
			return
		}
	}
}

func TestAsyncTitleSummarization(t *testing.T) {
	for _, tc := range []struct {
		name      string
		explicit  *string
		clientOut string
		want      string
	}{
		{"auto summarizes when title unset", nil, "Summarize project structure", "Summarize project structure"},
		{"explicit title not overwritten", strPtr("My custom title"), "SHOULD NOT APPLY", "My custom title"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, _ := testEngine(t, 4, &fakeAdapter{events: successEvents()})
			client := &stubProviderClient{content: tc.clientOut}
			e.SetTitleResolver(func(context.Context) (provider.Client, provider.Config, error) {
				return client, provider.Config{Kind: "openai-compatible", BaseURL: "http://example.invalid/v1", Model: "m"}, nil
			})
			tk := mustCreate(t, e, CreateRequest{Prompt: "请帮我总结一下这个仓库的整体结构，并指出主要模块", Title: tc.explicit})
			if tk.Title == "" {
				t.Fatal("expected immediate fallback or explicit title")
			}
			if tc.explicit == nil {
				waitCond(t, 2*time.Second, "title not summarized", func() bool {
					got, err := e.Get(context.Background(), tk.ID)
					return err == nil && got.Title == tc.want
				})
				return
			}
			waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
			if got, _ := e.Get(context.Background(), tk.ID); got.Title != tc.want {
				t.Fatalf("title=%q want %q", got.Title, tc.want)
			}
		})
	}
}

func TestCreateWorkspaceSetupAndErrors(t *testing.T) {
	ctx := context.Background()
	t.Run("worktree mode prepares and persists execution metadata", func(t *testing.T) {
		ad := &fakeAdapter{events: successEvents()}
		e, st := testEngine(t, 4, ad)
		rt := &fakeWorkspaceRuntime{}
		e.SetWorkspaceRuntime(rt)
		cwd := t.TempDir()
		tk := mustCreate(t, e, CreateRequest{Cwd: cwd, Prompt: "hi", WorkspaceMode: workspace.ModeWorktree})
		if len(rt.prepares) != 1 || rt.prepares[0].Requested != workspace.ModeWorktree || rt.prepares[0].Cwd != cwd || rt.prepares[0].TaskID != tk.ID {
			t.Fatalf("prepares=%+v", rt.prepares)
		}
		if tk.WorkspaceMode != string(workspace.ResolvedWorktree) || tk.ExecutionCwd == "" || tk.WorkspaceBranch == "" {
			t.Fatalf("task=%+v", tk)
		}
		ws, err := st.GetCurrentWorkspace(ctx, tk.ID)
		if err != nil || ws.Generation != 1 || ws.PhysicalRoot != tk.WorkspaceRoot {
			t.Fatalf("workspace=%+v err=%v", ws, err)
		}
		userSeq := firstUserSeq(t, st, tk.ID)
		if turn, err := st.GetTurnWorkspace(ctx, tk.ID, userSeq); err != nil || turn.WorkspaceID == nil || *turn.WorkspaceID != ws.ID || turn.Access != string(adapter.AccessWritable) {
			t.Fatalf("turn=%+v err=%v", turn, err)
		}
		if cp, err := st.GetCheckpointForWorkspace(ctx, tk.ID, userSeq, ws.ID); err != nil || cp.WorkspaceID != ws.ID {
			t.Fatalf("checkpoint=%+v err=%v", cp, err)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
		spec := ad.startedSpecs()[0]
		ws, _ = st.GetCurrentWorkspace(ctx, tk.ID)
		if spec.Cwd != tk.EffectiveCwd() || ws.RequestedExecutionID != spec.Execution.ID || spec.RunMeta.WorkspaceExecutionID != spec.Execution.ID {
			t.Fatalf("spec=%+v ws=%+v", spec, ws)
		}
	})

	t.Run("nil workspace runtime falls back to shared", func(t *testing.T) {
		ad := &fakeAdapter{events: successEvents()}
		e, _ := testEngine(t, 4, ad)
		cwd := t.TempDir()
		tk := mustCreate(t, e, CreateRequest{Cwd: cwd, Prompt: "hi"})
		if tk.WorkspaceMode != string(workspace.ResolvedShared) || tk.EffectiveCwd() != cwd {
			t.Fatalf("task=%+v", tk)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
		if got := ad.startedSpecs()[0].Cwd; got != cwd {
			t.Fatalf("adapter cwd=%q want %q", got, cwd)
		}
	})

	t.Run("detached source rejected", func(t *testing.T) {
		e, _ := testEngine(t, 1, &fakeAdapter{events: successEvents()})
		e.SetWorkspaceRuntime(&fakeWorkspaceRuntime{detached: true})
		if _, err := e.Create(ctx, CreateRequest{Agent: "claude-code", Cwd: t.TempDir(), Prompt: "edit", WorkspaceMode: workspace.ModeWorktree}); err == nil || !strings.Contains(err.Error(), "detached HEAD") {
			t.Fatalf("err=%v", err)
		}
	})

	t.Run("prepare failure inserts no task", func(t *testing.T) {
		ad := &fakeAdapter{events: successEvents()}
		e, st := testEngine(t, 4, ad)
		e.SetWorkspaceRuntime(&fakeWorkspaceRuntime{failPrep: workspace.ErrNotGit})
		if _, err := e.Create(ctx, CreateRequest{Agent: "claude-code", Cwd: "/tmp", Prompt: "hi", WorkspaceMode: workspace.ModeWorktree}); !errors.Is(err, workspace.ErrNotGit) {
			t.Fatalf("err=%v", err)
		}
		if tasks, _ := st.ListTasks(ctx, store.ListTasksOpts{Scope: store.Unscoped()}); len(tasks) != 0 || ad.startCount() != 0 {
			t.Fatalf("tasks=%d started=%d", len(tasks), ad.startCount())
		}
	})

	t.Run("insert failure cleans worktree", func(t *testing.T) {
		st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
		if err != nil {
			t.Fatal(err)
		}
		e := NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": &fakeAdapter{events: successEvents()}}, NewBus(), 1)
		rt := &fakeWorkspaceRuntime{}
		e.SetWorkspaceRuntime(rt)
		_ = st.Close()
		if _, err := e.Create(ctx, CreateRequest{Agent: "claude-code", Cwd: "/tmp", Prompt: "hi", WorkspaceMode: workspace.ModeAuto}); err == nil {
			t.Fatal("expected insert error")
		}
		waitCond(t, time.Second, "cleanup not called", func() bool {
			rt.mu.Lock()
			defer rt.mu.Unlock()
			return len(rt.cleanups) == 1
		})
	})
}

func TestLazyWorkspacePoliciesAndStartOne(t *testing.T) {
	ctx := context.Background()
	noHeadErr := errors.New("no commit here")
	for _, tc := range []struct {
		name        string
		resolve     func(context.Context, string) (workspace.SourceMetadata, error)
		wantPolicy  string
		wantFailure error
	}{
		{"no head falls back to shared", func(context.Context, string) (workspace.SourceMetadata, error) {
			return workspace.SourceMetadata{}, workspace.ErrNoHead
		}, string(store.WorkspacePolicyShared), nil},
		{"source repo selects auto", func(_ context.Context, cwd string) (workspace.SourceMetadata, error) {
			return workspace.SourceMetadata{Cwd: cwd, SourceRoot: cwd, Scope: ".", TargetBranch: "main", HeadOID: strings.Repeat("d", 40)}, nil
		}, string(store.WorkspacePolicyAuto), nil},
		{"unreadable directory returns error", func(context.Context, string) (workspace.SourceMetadata, error) {
			return workspace.SourceMetadata{}, noHeadErr
		}, "", noHeadErr},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, _ := lazyEngine(t, &fakeWorkspaceRuntime{resolveSource: tc.resolve})
			created, err := e.Create(ctx, CreateRequest{Agent: "claude-code", Cwd: t.TempDir(), Prompt: "work here"})
			if tc.wantFailure != nil {
				if !errors.Is(err, tc.wantFailure) {
					t.Fatalf("err=%v want %v", err, tc.wantFailure)
				}
				return
			}
			if err != nil || created.WorkspacePolicy != tc.wantPolicy {
				t.Fatalf("created=%+v err=%v", created, err)
			}
		})
	}

	t.Run("yolo task in repo vs plain folder", func(t *testing.T) {
		for _, plain := range []bool{false, true} {
			rt := &fakeWorkspaceRuntime{}
			if plain {
				rt.resolveSource = func(context.Context, string) (workspace.SourceMetadata, error) {
					return workspace.SourceMetadata{}, workspace.ErrNoHead
				}
			}
			e, ad := lazyEngine(t, rt)
			dir := t.TempDir()
			created := mustCreate(t, e, CreateRequest{Cwd: dir, Prompt: "fix it", PermissionMode: adapter.PermissionYOLO})
			final := waitStatus(t, e, created.ID, StatusSucceeded, 2*time.Second)
			spec := ad.startedSpecs()[0]
			if len(rt.prepares) != 0 {
				t.Fatalf("unexpected eager prepares: %+v", rt.prepares)
			}
			if plain && (created.WorkspacePolicy != string(store.WorkspacePolicyShared) || final.CurrentWorkspaceID != "" || spec.RunMeta.WorkspaceAccess != adapter.AccessShared || spec.Cwd != final.ExecutionCwd) {
				t.Fatalf("plain yolo got policy=%s ws=%s spec=%+v", created.WorkspacePolicy, final.CurrentWorkspaceID, spec)
			} else if !plain && (created.WorkspacePolicy != string(store.WorkspacePolicyAuto) || final.CurrentWorkspaceID == "" || spec.RunMeta.WorkspaceAccess != adapter.AccessWritable || spec.Cwd != filepath.Join(dir, final.ID+"-g1")) {
				t.Fatalf("repo yolo got policy=%s ws=%s spec=%+v", created.WorkspacePolicy, final.CurrentWorkspaceID, spec)
			}
		}
	})

	t.Run("startOne lazy read-only vs yolo promotion and stale pointer recovery", func(t *testing.T) {
		runStartOne := func(e *Engine, id, runID string) {
			e.mu.Lock()
			e.active = 1
			e.mu.Unlock()
			e.setActiveRun(id, runID)
			e.startOne(id, runID)
		}
		for _, tc := range []struct {
			name, perm, staleID, wantStatus string
			failPrep                        error
			wantAccess                      adapter.WorkspaceAccess
			wantStarts                      int
		}{
			{"non-yolo lazy stays source read-only", adapter.PermissionDefault, "", StatusSucceeded, nil, adapter.AccessSourceReadOnly, 1},
			{"non-yolo stale pointer stays source read-only", adapter.PermissionDefault, ":g1", StatusSucceeded, nil, adapter.AccessSourceReadOnly, 1},
			{"yolo stale pointer fails closed", adapter.PermissionYOLO, ":g1", StatusFailed, nil, "", 0},
			{"yolo failed promotion orphans g1", adapter.PermissionYOLO, "", StatusFailed, errors.New("worktree add failed"), "", 0},
		} {
			t.Run(tc.name, func(t *testing.T) {
				ad := &fakeAdapter{events: successEvents()}
				e, st := testEngine(t, 1, ad)
				rt := &fakeWorkspaceRuntime{failPrep: tc.failPrep}
				e.SetWorkspaceRuntime(rt)
				tk := yoloLazyTask("01STARTONE000000000000000"+tc.name[:1], t.TempDir())
				tk.PermissionMode = tc.perm
				if tc.staleID != "" {
					tk.CurrentWorkspaceID = tk.ID + tc.staleID
				}
				insertTask(t, st, tk)
				runStartOne(e, tk.ID, "run-1")
				if final, _ := e.Get(ctx, tk.ID); final.Status != tc.wantStatus || ad.startCount() != tc.wantStarts {
					t.Fatalf("final=%+v starts=%d want status=%s starts=%d", final, ad.startCount(), tc.wantStatus, tc.wantStarts)
				}
				if tc.wantStarts == 1 {
					if spec := ad.startedSpecs()[0]; spec.RunMeta.WorkspaceAccess != tc.wantAccess || spec.RunMeta.WorkspaceExecutionID != spec.Execution.ID {
						t.Fatalf("spec=%+v", spec)
					}
					if tc.staleID == "" {
						if _, err := st.GetCurrentWorkspace(ctx, tk.ID); !errors.Is(err, store.ErrNotFound) {
							t.Fatalf("lazy turn allocated workspace: %v", err)
						}
					}
				} else if tc.failPrep != nil {
					if _, err := st.GetCurrentWorkspace(ctx, tk.ID); !errors.Is(err, store.ErrNotFound) {
						t.Fatalf("failed promotion left current workspace: %v", err)
					}
					if gen, err := st.GetWorkspace(ctx, tk.ID+":g1"); err != nil || gen.State != store.WorkspaceOrphaned {
						t.Fatalf("g1=%+v err=%v", gen, err)
					}
					rt.setFailPrep(nil)
					queued := StatusQueued
					_ = st.UpdateTask(ctx, tk.ID, store.TaskPatch{Status: &queued})
					runStartOne(e, tk.ID, "retry-run")
					if _, err := st.GetWorkspace(ctx, tk.ID+":g2"); err != nil || ad.startedSpecs()[0].RunMeta.WorkspaceAccess != adapter.AccessWritable {
						t.Fatalf("retry g2 err=%v specs=%+v", err, ad.startedSpecs())
					}
				}
			})
		}
	})
}

func TestNextTurnCheckpointRoundRecording(t *testing.T) {
	treeForSeq := func(seq int) string { return strings.Repeat(string(byte('1'+(seq%8))), 40) }
	capture := func(_ context.Context, _ workspace.Metadata, taskID string, seq int) (workspace.Checkpoint, error) {
		return workspace.Checkpoint{TaskID: taskID, EventSeq: seq, HeadOID: strings.Repeat("a", 40), TreeOID: treeForSeq(seq), SizeBytes: 1, CreatedAt: int64(seq)}, nil
	}
	for _, failDiff := range []bool{false, true} {
		t.Run(map[bool]string{false: "records round change", true: "skips round when diff fails"}[failDiff], func(t *testing.T) {
			e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
			rt := &fakeWorkspaceRuntime{capture: capture}
			var pairs [][2]string
			if failDiff {
				rt.failTreeDiff = workspace.ErrCheckpointUnavailable
			} else {
				rt.treeDiff = func(base, head string) ([]workspace.Change, error) {
					pairs = append(pairs, [2]string{base, head})
					return []workspace.Change{{Path: "internal/app.go", Status: "modified", Additions: 4, Deletions: 1}}, nil
				}
			}
			e.SetWorkspaceRuntime(rt)
			tk := mustCreate(t, e, CreateRequest{Prompt: "first", WorkspaceMode: workspace.ModeWorktree})
			waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
			firstUser := firstUserSeq(t, st, tk.ID)
			mustFollowUp(t, e, tk.ID, "second")
			waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

			var rounds []map[string]any
			for _, ev := range listEvents(t, st, tk.ID) {
				if ev.Type == "round_changed" {
					var m map[string]any
					_ = json.Unmarshal(ev.Payload, &m)
					rounds = append(rounds, m)
				}
			}
			if failDiff {
				if len(rounds) != 0 {
					t.Fatalf("unexpected rounds: %+v", rounds)
				}
				if cps, _ := st.ListCheckpoints(context.Background(), tk.ID); len(cps) != 2 {
					t.Fatalf("checkpoints=%d want 2", len(cps))
				}
				return
			}
			if len(pairs) != 1 || pairs[0][0] != treeForSeq(firstUser) || len(rounds) != 1 || int(rounds[0]["from_seq"].(float64)) != firstUser || int(rounds[0]["total"].(float64)) != 1 {
				t.Fatalf("pairs=%v rounds=%+v", pairs, rounds)
			}
		})
	}
}

type fakeSkillResolver struct{}

func (fakeSkillResolver) Context(context.Context, string, string) (skills.Context, error) {
	return skills.Context{
		Instructions: "## Skill test-skill@1.0.0\nUse the test procedure.",
		References:   []skills.Reference{{Name: "test-skill", Version: "1.0.0", Scope: skills.ScopeUser, Source: "test"}},
	}, nil
}

func TestConfiguredEngineLifecycleAndSkills(t *testing.T) {
	if _, err := NewConfiguredEngine(EngineConfig{}); err == nil {
		t.Fatal("expected configuration error")
	} else {
		for _, dep := range []string{"Store", "Agents", "Workspace", "DefaultPreference", "ProviderEntryResolver"} {
			if !strings.Contains(err.Error(), dep) {
				t.Errorf("error %q missing %s", err, dep)
			}
		}
	}

	ctx := context.Background()
	st := openTestStore(t)
	const orphanID = "01ORPHANSTARTUP00000000001"
	insertTask(t, st, store.Task{ID: orphanID, Status: StatusRunning})

	engine := newConfiguredTestEngine(t, st)
	engine.SetSkillResolver(fakeSkillResolver{})
	if engine.Started() {
		t.Fatal("reported started before Start")
	}
	if _, err := engine.Create(ctx, CreateRequest{Cwd: "/tmp", Prompt: "early"}); !errors.Is(err, ErrEngineNotStarted) {
		t.Fatalf("Create before Start err=%v", err)
	}
	if before, _ := st.GetTask(ctx, orphanID); before.Status != StatusRunning {
		t.Fatalf("orphan mutated before Start: %s", before.Status)
	}
	if err := engine.Start(ctx); err != nil || !engine.Started() {
		t.Fatalf("Start failed: %v started=%v", err, engine.Started())
	}
	if after, _ := st.GetTask(ctx, orphanID); after.Status != StatusFailed {
		t.Fatalf("orphan status=%s want failed", after.Status)
	}
	if err := engine.Start(ctx); err != nil {
		t.Fatalf("second Start should be idempotent: %v", err)
	}

	created := mustCreate(t, engine, CreateRequest{Cwd: t.TempDir(), Prompt: "check the release"})
	if !strings.Contains(created.Prompt, "test-skill@1.0.0") || !strings.Contains(created.Prompt, "User request:\ncheck the release") {
		t.Fatalf("prompt=%q", created.Prompt)
	}
	var sawSkill bool
	for _, ev := range listEvents(t, st, created.ID) {
		if ev.Type == "skill_context" && strings.Contains(string(ev.Payload), "test-skill") {
			sawSkill = true
		}
	}
	if !sawSkill {
		t.Fatal("skill_context audit event missing")
	}

	st2 := openTestStore(t)
	eng2 := newConfiguredTestEngine(t, st2)
	eng2.expiryInterval, eng2.approvalTTL = time.Millisecond, time.Millisecond
	startCtx, cancel := context.WithCancel(ctx)
	if err := eng2.Start(startCtx); err != nil {
		t.Fatal(err)
	}
	cancel()
	const expTaskID, expAppID = "01EXPIRYENGINECONTEXT00001", "01EXPIRYAPPROVAL000000001"
	insertTask(t, st2, store.Task{ID: expTaskID, Status: StatusSucceeded})
	if err := st2.InsertApproval(ctx, store.Approval{
		ID: expAppID, TaskID: expTaskID, Kind: "tool", Payload: json.RawMessage(`{}`),
		Decision: store.DecisionPending, CreatedAt: store.NowMilli() - 100,
	}); err != nil {
		t.Fatal(err)
	}
	waitCond(t, time.Second, "approval expiry loop stopped with startup context", func() bool {
		a, err := st2.GetApproval(ctx, expAppID)
		return err == nil && a.Decision == store.DecisionExpired
	})
}
