package task

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
)

func TestForwardWorkerEventsRecordsUsageLedger(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	const taskID = "01WORKERUSAGE0000000000001"
	insertTask(t, st, store.Task{ID: taskID, Title: "usage", Agent: "kin", Status: StatusRunning})
	engine := NewEngine(st, nil, NewBus(), 1)
	engine.setActiveRun(taskID, "turn-1")

	ch := make(chan adapter.Event, 2)
	ch <- adapter.Event{Type: "usage", Payload: json.RawMessage(`{"agent":"codex","model":"gpt-5-codex","input_tokens":12,"output_tokens":3}`)}
	ch <- adapter.Event{Type: "result", Payload: json.RawMessage(`{"is_error":false,"result":"done"}`)}
	close(ch)
	if _, failed := engine.forwardWorkerEvents(ctx, taskID, "turn-1", "codex", "gpt-5-codex",
		adapter.ExecutionRef{ID: "exec-1", Agent: "codex"}, &fakeHandle{ch: ch, cancelCh: make(chan struct{})}); failed {
		t.Fatal("worker failed")
	}
	records, err := st.ListUsageRecords(ctx, taskID)
	if err != nil || len(records) != 1 || records[0].InputTokens == nil || *records[0].InputTokens != 12 {
		t.Fatalf("records=%+v err=%v", records, err)
	}
	if got, _ := st.GetTask(ctx, taskID); got.TokensIn != 12 || got.TokensOut != 3 {
		t.Fatalf("usage=%d/%d", got.TokensIn, got.TokensOut)
	}
}

func TestStampAttributionAndEventMeta(t *testing.T) {
	t.Run("stampSpeaker model handling", func(t *testing.T) {
		for _, tc := range []struct {
			name, raw, selected, wantModel string
			wantAbsent                     bool
		}{
			{"selected model added", `{"role":"assistant"}`, "openai/gpt-5.5", "openai/gpt-5.5", false},
			{"adapter model wins", `{"role":"assistant","model":"claude-opus-4-1"}`, "opus", "claude-opus-4-1", false},
			{"empty model omitted", `{"role":"assistant"}`, "", "", true},
		} {
			var p map[string]any
			if err := json.Unmarshal(stampSpeaker(json.RawMessage(tc.raw), "kin", tc.selected, adapter.ExecutionRef{}), &p); err != nil {
				t.Fatal(err)
			}
			m, ok := p["model"]
			if tc.wantAbsent && ok || (!tc.wantAbsent && m != tc.wantModel) {
				t.Fatalf("%s: model=%#v exists=%v want %q", tc.name, m, ok, tc.wantModel)
			}
		}
	})

	t.Run("stampWorker and stampAgent carry attribution and visibility", func(t *testing.T) {
		raw := stampWorker(json.RawMessage(`{"role":"assistant"}`), "codex", "gpt-5.5-codex",
			adapter.ExecutionRef{ID: "attempt-1", Step: 2, Agent: "codex", Model: "gpt-5.5-codex"}, "turn-1")
		var p map[string]any
		if err := json.Unmarshal(raw, &p); err != nil {
			t.Fatal(err)
		}
		vis, _ := p["visibility"].(map[string]any)
		if p["model"] != "gpt-5.5-codex" || p["execution_id"] != "attempt-1" || p["run_execution_id"] != "turn-1" ||
			vis["user"] != false || vis["task"] != true {
			t.Fatalf("worker payload=%+v", p)
		}

		host := stampAgent(json.RawMessage(`{"role":"assistant"}`), "kin", "m", false, adapter.ExecutionRef{ID: "turn-1"})
		p = nil
		_ = json.Unmarshal(host, &p)
		if _, exists := p["run_execution_id"]; exists {
			t.Fatal("host event must not have run_execution_id")
		}
	})

	t.Run("MarshalMessage and ApplyAttribution", func(t *testing.T) {
		vis := VisibilityUserFacing()
		raw, err := MarshalMessage("hello", EventAttribution{
			Speaker: "kin", Agent: "kin", Source: OriginOrchestrator, Phase: PhaseSummary, Role: "assistant",
			Visibility: &vis, Execution: adapter.ExecutionRef{ID: "exec-1", Agent: "kin", Step: 0, Model: "m1"},
		})
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		visMap, _ := m["visibility"].(map[string]any)
		if _, hasStep := m["execution_step"]; hasStep || m["speaker"] != "kin" || m["source"] != OriginOrchestrator ||
			m["phase"] != PhaseSummary || m["execution_id"] != "exec-1" || m["execution_model"] != "m1" ||
			visMap["user"] != true || visMap["task"] != true {
			t.Fatalf("marshaled=%+v", m)
		}

		explicit := map[string]any{"visibility": map[string]bool{"user": false, "task": true}}
		ApplyAttribution(explicit, EventAttribution{Speaker: "codex", Agent: "codex", Source: OriginWorker, Visibility: &vis})
		if explicit["visibility"].(map[string]bool)["user"] != false || explicit["speaker"] != "codex" {
			t.Fatalf("ApplyAttribution=%+v", explicit)
		}
	})
}

func TestEffectiveStepModel(t *testing.T) {
	opus, claudeOpus := "opus", "claude-opus-4-8"
	for _, tc := range []struct {
		name string
		task store.Task
		step DelegateStep
		want string
	}{
		{"explicit normalized", store.Task{Agent: "claude-code", Model: &opus}, DelegateStep{Agent: "claude-code", Model: "haiku"}, "claude-haiku-4-5"},
		{"cross-agent @kin ignores host", store.Task{Agent: "claude-code", Model: &opus}, DelegateStep{Agent: "kin"}, ""},
		{"cross-agent @codex ignores host", store.Task{Agent: "kin", Model: &claudeOpus}, DelegateStep{Agent: "codex"}, ""},
		{"same-agent inherits host", store.Task{Agent: "claude-code", Model: &opus}, DelegateStep{Agent: "claude-code"}, "opus"},
		{"explicit full id kept", store.Task{Agent: "claude-code", Model: &opus}, DelegateStep{Agent: "kin", Model: "provider/my-model"}, "provider/my-model"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := effectiveStepModel(tc.task, tc.step); got != tc.want {
				t.Fatalf("got=%q want %q", got, tc.want)
			}
		})
	}
}

func TestNoWorkerEventClaimsTheHostsChatColumn(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	const taskID = "01WORKERVISIBILITY000000001"
	insertTask(t, st, store.Task{ID: taskID, Title: "visibility", Agent: "kin", Status: StatusRunning})
	engine := NewEngine(st, nil, NewBus(), 1)
	engine.setActiveRun(taskID, "turn-1")

	cases := []struct{ typ, payload string }{
		{"message", `{"role":"assistant","content":[{"type":"text","text":"hi"}],"partial":false}`},
		{"tool_use", `{"name":"Bash","tool_name":"Bash","input":{"command":"ls"},"status":"running"}`},
		{"tool_result", `{"name":"Bash","tool_name":"Bash","output":"ok","ok":true,"status":"done"}`},
		{"raw_output", `{"text":"cli noise"}`},
		{"result", `{"is_error":false,"result":"done"}`},
	}
	ch := make(chan adapter.Event, len(cases))
	for _, tc := range cases {
		ch <- adapter.Event{Type: tc.typ, Payload: json.RawMessage(tc.payload)}
	}
	close(ch)
	if _, failed := engine.forwardWorkerEvents(ctx, taskID, "turn-1", "codex", "gpt-5.5-codex",
		adapter.ExecutionRef{ID: "exec-1", Step: 2, Agent: "codex", Model: "gpt-5.5-codex"},
		&fakeHandle{ch: ch, cancelCh: make(chan struct{})}); failed {
		t.Fatal("worker failed")
	}
	seen := map[string]bool{}
	for _, ev := range listEvents(t, st, taskID) {
		var p map[string]any
		_ = json.Unmarshal(ev.Payload, &p)
		if ev.Type == "message" && p["role"] == "user" {
			continue
		}
		vis, _ := p["visibility"].(map[string]any)
		step, _ := p["execution_step"].(float64)
		if vis["user"] != false || vis["task"] != true || p["execution_id"] != "exec-1" || int(step) != 2 {
			t.Fatalf("%s payload=%+v", ev.Type, p)
		}
		seen[ev.Type] = true
	}
	for _, tc := range cases {
		if !seen[tc.typ] {
			t.Fatalf("missing %s", tc.typ)
		}
	}
}

func TestCancelWorkerStep(t *testing.T) {
	ctx := context.Background()
	setupOrch := func(t *testing.T, claude, codex adapter.Adapter) (*Engine, *store.Store) {
		t.Helper()
		host := &fakeAdapter{events: successEvents()}
		ads := map[string]adapter.Adapter{"kin": host, "claude-code": claude}
		if codex != nil {
			ads["codex"] = codex
		}
		e, st := testEngineWithAdapters(t, 4, ads)
		e.SetDefaultAgentFn(func() string { return "kin" })
		return e, st
	}

	t.Run("stops only target worker and preserves peer", func(t *testing.T) {
		claude := &fakeAdapter{events: []adapter.Event{{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1"}`)}}, runFor: time.Hour}
		e, st := setupOrch(t, claude, &fakeAdapter{events: successEvents()})
		tk := mustCreate(t, e, CreateRequest{Agent: "kin", Prompt: "@claude-code investigate the flake @codex review the fix"})
		step := waitWorkerStep(t, st, tk.ID, "claude-code", "running", 3*time.Second)

		var execRef adapter.ExecutionRef
		if err := json.Unmarshal([]byte(step.ExecutionRef), &execRef); err != nil || execRef.ID == "" {
			t.Fatalf("ref=%q err=%v", step.ExecutionRef, err)
		}
		if _, err := e.RequestApproval(ctx, CreateApprovalRequest{
			TaskID: tk.ID, Kind: "tool_use", ExecutionID: execRef.ID,
			ExecutionAgent: "claude-code", ExecutionStep: step.StepIndex + 1,
		}); err != nil {
			t.Fatal(err)
		}
		if err := e.CancelWorkerStep(ctx, tk.ID, step.ExecutionID, step.StepIndex); err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		canceled := waitWorkerStep(t, st, tk.ID, "claude-code", StatusCanceled, time.Second)
		reviewed := waitWorkerStep(t, st, tk.ID, "codex", "succeeded", time.Second)
		if canceled.Error != "" || canceled.ResultSummary != "" || reviewed.StepIndex == canceled.StepIndex {
			t.Fatalf("canceled=%+v reviewed=%+v", canceled, reviewed)
		}
		if pending, _ := st.ListPendingForTask(ctx, tk.ID); len(pending) != 0 {
			t.Fatalf("pending approvals=%+v", pending)
		}
		var sawNote, sawWorkerEv bool
		for _, ev := range listEvents(t, st, tk.ID) {
			if strings.Contains(string(ev.Payload), "worker was stopped") {
				sawNote = true
			}
			var p map[string]any
			if ev.Type != "approval_requested" && ev.Type != "approval_decided" &&
				json.Unmarshal(ev.Payload, &p) == nil && p["run_execution_id"] == step.ExecutionID {
				sawWorkerEv = true
				if p["execution_id"] == step.ExecutionID {
					t.Fatalf("attempt id equals run id: %+v", p)
				}
			}
		}
		if !sawNote || !sawWorkerEv {
			t.Fatalf("sawNote=%v sawWorkerEv=%v", sawNote, sawWorkerEv)
		}
	})

	t.Run("stopping the only worker cancels the task", func(t *testing.T) {
		claude := &fakeAdapter{events: []adapter.Event{{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1"}`)}}, runFor: time.Hour}
		e, st := setupOrch(t, claude, nil)
		tk := mustCreate(t, e, CreateRequest{Agent: "kin", Prompt: "@claude-code investigate the flake"})
		step := waitWorkerStep(t, st, tk.ID, "claude-code", "running", 3*time.Second)
		if err := e.CancelWorkerStep(ctx, tk.ID, step.ExecutionID, step.StepIndex); err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, tk.ID, StatusCanceled, 3*time.Second)
		var saw bool
		for _, ev := range listEvents(t, st, tk.ID) {
			if strings.Contains(string(ev.Payload), "The only worker was stopped") {
				saw = true
			}
		}
		if !saw {
			t.Fatal("missing stopped worker summary")
		}
	})

	t.Run("idempotent cancel and terminal row mark", func(t *testing.T) {
		for _, initialStatus := range []string{"running", StatusCanceled} {
			e, st := testEngine(t, 1, &fakeAdapter{events: successEvents()})
			taskID := "01CANCELSTEP000000000000" + initialStatus[:1]
			const runID = "run-1"
			insertTask(t, st, store.Task{ID: taskID, Agent: "kin", Status: StatusRunning})
			if err := st.InsertWorkerPlan(ctx, []store.WorkerStep{{
				TaskID: taskID, ExecutionID: runID, StepIndex: 0, Agent: "claude-code",
				Status: initialStatus, Attempt: 1, CreatedAt: store.NowMilli(),
			}}); err != nil {
				t.Fatal(err)
			}
			e.setActiveRun(taskID, runID)
			if !e.registerWorkerStepHandle(taskID, runID, 0, &fakeHandle{ch: make(chan adapter.Event), cancelCh: make(chan struct{})}) {
				t.Fatal("handle refused")
			}
			if err := e.CancelWorkerStep(ctx, taskID, runID, 0); err != nil {
				t.Fatal(err)
			}
			if err := e.CancelWorkerStep(ctx, taskID, runID, 0); err != nil {
				t.Fatal(err)
			}
			if !e.workerStepCanceled(taskID, runID, 0) {
				t.Fatal("cancel mark lost")
			}
			retry := &fakeHandle{ch: make(chan adapter.Event), cancelCh: make(chan struct{})}
			if e.registerWorkerStepHandle(taskID, runID, 0, retry) || !retry.canceled {
				t.Fatal("stopped step accepted or failed to cancel retry handle")
			}
		}
	})

	t.Run("refuses finished step", func(t *testing.T) {
		e, st := setupOrch(t, &fakeAdapter{events: successEvents()}, nil)
		tk := mustCreate(t, e, CreateRequest{Agent: "kin", Prompt: "@claude-code review it"})
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		step := waitWorkerStep(t, st, tk.ID, "claude-code", "succeeded", time.Second)
		if err := e.CancelWorkerStep(ctx, tk.ID, step.ExecutionID, step.StepIndex); !errors.Is(err, ErrWorkerStepNotRunning) {
			t.Fatalf("err=%v want ErrWorkerStepNotRunning", err)
		}
	})
}
