package task

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
)

func blockingWorkerAdapter(release chan struct{}) (ad *fakeAdapter, started, canceled chan struct{}) {
	started, canceled = make(chan struct{}), make(chan struct{})
	var cancelOnce sync.Once
	ad = &fakeAdapter{startFn: func(context.Context, adapter.TaskSpec, int) (adapter.RunHandle, error) {
		close(started)
		if release != nil {
			<-release
		}
		evCh := make(chan adapter.Event)
		go func() {
			<-canceled
			close(evCh)
		}()
		return &blockingTestHandle{events: evCh, canceled: canceled, once: &cancelOnce}, nil
	}}
	return ad, started, canceled
}

type blockingTestHandle struct {
	canceled chan struct{}
	events   chan adapter.Event
	once     *sync.Once
}

func (h *blockingTestHandle) Events() <-chan adapter.Event { return h.events }
func (h *blockingTestHandle) Cancel() error {
	h.once.Do(func() { close(h.canceled) })
	return nil
}

func TestFollowUpCancelsEarlierWorkerWhileLaterStartIsBlocked(t *testing.T) {
	first, _, firstCanceled := blockingWorkerAdapter(nil)
	secondRelease := make(chan struct{})
	second, secondStarted, _ := blockingWorkerAdapter(secondRelease)
	e, _ := testEngineWithAdapters(t, 2, map[string]adapter.Adapter{
		"kin":         &fakeAdapter{events: successEvents()},
		"claude-code": first,
		"codex":       second,
	})
	ctx := context.Background()
	tk := mustCreate(t, e, CreateRequest{Agent: "kin", Cwd: t.TempDir(), Prompt: "@claude inspect auth @codex inspect storage"})
	select {
	case <-secondStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("second worker Start did not block")
	}
	if _, err := e.FollowUpWith(ctx, tk.ID, FollowUpRequest{Prompt: "continue with the new direction", Interrupt: true}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-firstCanceled:
	case <-time.After(250 * time.Millisecond):
		t.Fatal("first worker not canceled while second Start blocked")
	}
	close(secondRelease)
	waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
}

func TestWorkerExecutionIDsDistinctAndRetried(t *testing.T) {
	metaPayload := mustJSON(map[string]any{"role": "assistant", "content": []map[string]string{{"type": "text", "text": "I am a task worker; reply with findings only."}}, "partial": false})
	okPayload := mustJSON(map[string]any{"role": "assistant", "content": []map[string]string{{"type": "text", "text": "real findings from worker"}}, "partial": false})
	resultDone := json.RawMessage(`{"is_error":false,"subtype":"success"}`)

	claude := &fakeAdapter{events: []adapter.Event{
		{Type: "task_started", Payload: json.RawMessage(`{"session_id":"w1"}`)},
		{Type: "message", Payload: okPayload},
		{Type: "result", Payload: resultDone},
	}}
	codex := &fakeAdapter{batches: [][]adapter.Event{
		{{Type: "task_started", Payload: json.RawMessage(`{"session_id":"c1"}`)}, {Type: "message", Payload: metaPayload}, {Type: "result", Payload: resultDone}},
		{{Type: "task_started", Payload: json.RawMessage(`{"session_id":"c2"}`)}, {Type: "message", Payload: okPayload}, {Type: "result", Payload: resultDone}},
	}}
	e, st := testEngineWithAdapters(t, 4, map[string]adapter.Adapter{
		"kin": &fakeAdapter{events: successEvents()}, "claude-code": claude, "codex": codex,
	})
	e.SetDefaultAgentFn(func() string { return "kin" })
	tk := mustCreate(t, e, CreateRequest{Agent: "kin", Prompt: "please @claude-code and @codex investigate"})
	waitStatus(t, e, tk.ID, StatusSucceeded, 5*time.Second)

	cs, xs := claude.startedSpecs(), codex.startedSpecs()
	if len(cs) < 1 || len(xs) < 2 {
		t.Fatalf("starts claude=%d codex=%d", len(cs), len(xs))
	}
	ids, owners := map[string]bool{}, map[string]bool{}
	for _, sp := range append(cs, xs...) {
		if sp.ID != tk.ID || sp.Execution.ID == "" || ids[sp.Execution.ID] || sp.Execution.Step <= 0 || sp.Execution.Agent == "" || sp.RunMeta.WorkspaceExecutionID == "" {
			t.Fatalf("bad spec=%+v", sp)
		}
		ids[sp.Execution.ID] = true
		owners[sp.RunMeta.WorkspaceExecutionID] = true
	}
	if len(ids) < 3 || len(owners) != 1 {
		t.Fatalf("ids=%d owners=%v", len(ids), owners)
	}
	var sawMeta int
	for _, ev := range listEvents(t, st, tk.ID) {
		var m map[string]any
		if json.Unmarshal(ev.Payload, &m) == nil {
			if eid, _ := m["execution_id"].(string); eid != "" {
				if m["execution_agent"] == nil && m["speaker"] == nil {
					t.Fatalf("execution_id without agent/speaker: %v", m)
				}
				sawMeta++
			}
		}
	}
	if sawMeta == 0 {
		t.Fatal("no worker events stamped with execution_id")
	}
}

func TestRequestApprovalExecutionAttribution(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 4, longRunningAdapter())
	tk := mustCreate(t, e, CreateRequest{Prompt: "x"})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)

	a, err := e.RequestApproval(ctx, CreateApprovalRequest{
		TaskID: tk.ID, Kind: "tool_use", Payload: json.RawMessage(`{"tool_name":"Write"}`),
		ExecutionID: "01EXECRUNTEST0000000001", ExecutionAgent: "codex", ExecutionStep: 2, ExecutionModel: "gpt-test",
	})
	if err != nil || a.ExecutionID == nil || *a.ExecutionID != "01EXECRUNTEST0000000001" ||
		*a.ExecutionAgent != "codex" || *a.ExecutionStep != 2 || *a.ExecutionModel != "gpt-test" {
		t.Fatalf("a=%+v err=%v", a, err)
	}
	b, err := e.RequestApproval(ctx, CreateApprovalRequest{
		TaskID: tk.ID, Kind: "tool_use", Payload: json.RawMessage(`{"tool_name":"Bash"}`),
		ExecutionID: "01EXECRUNTEST0000000002", ExecutionAgent: "claude-code", ExecutionStep: 1,
	})
	if err != nil || b.TaskID != a.TaskID || *b.ExecutionID == *a.ExecutionID {
		t.Fatalf("b=%+v err=%v", b, err)
	}
	c, err := e.RequestApproval(ctx, CreateApprovalRequest{TaskID: tk.ID, Kind: "tool_use", Payload: json.RawMessage(`{}`)})
	if err != nil || c.ExecutionID != nil || c.ExecutionAgent != nil || c.ExecutionStep != nil || c.ExecutionModel != nil {
		t.Fatalf("historical empty=%+v err=%v", c, err)
	}
	var found bool
	for _, ev := range listEvents(t, st, tk.ID) {
		var m map[string]any
		if ev.Type == "approval_requested" && json.Unmarshal(ev.Payload, &m) == nil && m["approval_id"] == a.ID {
			if m["execution_id"] == "01EXECRUNTEST0000000001" && m["execution_agent"] == "codex" {
				found = true
			}
		}
	}
	if !found {
		t.Fatal("approval_requested missing execution metadata")
	}

	for _, tc := range []struct {
		name    string
		req     CreateApprovalRequest
		wantErr bool
	}{
		{"agent without id", CreateApprovalRequest{TaskID: tk.ID, Kind: "tool_use", ExecutionAgent: "codex"}, true},
		{"step without id", CreateApprovalRequest{TaskID: tk.ID, Kind: "tool_use", ExecutionStep: 1}, true},
		{"model without id", CreateApprovalRequest{TaskID: tk.ID, Kind: "tool_use", ExecutionModel: "gpt-x"}, true},
		{"id without agent", CreateApprovalRequest{TaskID: tk.ID, Kind: "tool_use", ExecutionID: "01EXECONLY0000000000001"}, true},
		{"host-shaped id+agent", CreateApprovalRequest{TaskID: tk.ID, Kind: "tool_use", ExecutionID: "01EXECHOST0000000000001", ExecutionAgent: "claude-code"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tc.req.Payload = json.RawMessage(`{}`)
			_, err := e.RequestApproval(ctx, tc.req)
			if (err != nil) != tc.wantErr {
				t.Fatalf("err=%v wantErr=%v", err, tc.wantErr)
			}
		})
	}
}

type errReader struct{}

func (errReader) Read([]byte) (int, error) { return 0, errors.New("entropy exhausted") }

func TestHostStartFailsWhenExecutionIDUnavailable(t *testing.T) {
	e, st := testEngine(t, 2, &fakeAdapter{events: successEvents()})
	id, err := e.newID()
	if err != nil {
		t.Fatal(err)
	}
	insertTask(t, st, store.Task{ID: id, Status: StatusQueued})
	e.entropy = errReader{}
	e.mu.Lock()
	e.queue = append(e.queue, id)
	e.mu.Unlock()
	e.pump()
	waitStatus(t, e, id, StatusFailed, 3*time.Second)
	if reportsNaming(t, st, id, 0, "execution id") == 0 {
		t.Fatal("expected execution id error event")
	}
}

func TestNormalizeExecutionAttribution(t *testing.T) {
	for _, tc := range []struct {
		id, agent string
		step      int
		model     string
		wantErr   bool
	}{
		{"", "", 0, "", false},
		{"", "codex", 0, "", true},
		{"", "", 2, "", true},
		{"", "", 0, "m", true},
		{"E1", "", 1, "", true},
		{"E1", "claude-code", 0, "sonnet", false},
		{"E2", "codex", 2, "gpt", false},
	} {
		id, ag, step, model, err := normalizeExecutionAttribution(tc.id, tc.agent, tc.step, tc.model)
		if (err != nil) != tc.wantErr || (!tc.wantErr && (id != tc.id || ag != tc.agent || step != tc.step || model != tc.model)) {
			t.Fatalf("(%q,%q,%d,%q)->(%q,%q,%d,%q,%v)", tc.id, tc.agent, tc.step, tc.model, id, ag, step, model, err)
		}
	}
}
