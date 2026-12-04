package task

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
)

func hangThenOKAdapter() *fakeAdapter {
	return &fakeAdapter{startFn: func(_ context.Context, _ adapter.TaskSpec, idx int) (adapter.RunHandle, error) {
		ch := make(chan adapter.Event, 8)
		h := &fakeHandle{ch: ch, cancelCh: make(chan struct{})}
		go func() {
			defer close(ch)
			ch <- adapter.Event{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1","subtype":"init"}`)}
			if idx == 0 {
				select {
				case <-h.cancelCh:
					ch <- adapter.Event{Type: "error", Payload: json.RawMessage(`{"message":"canceled"}`)}
					ch <- adapter.Event{Type: "result", Payload: json.RawMessage(`{"is_error":true}`)}
					return
				case <-time.After(5 * time.Second):
					return
				}
			}
			ch <- adapter.Event{Type: "message", Payload: json.RawMessage(`{"role":"assistant","content":[{"type":"text","text":"ok"}],"partial":false}`)}
			ch <- adapter.Event{Type: "result", Payload: json.RawMessage(`{"cost_usd":0.01,"total_cost_usd":0.01,"tokens_in":10,"tokens_out":5,"is_error":false}`)}
		}()
		return h, nil
	}}
}

func TestWaitingApprovalTransition(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 4, longRunningAdapter())
	tk := mustCreate(t, e, CreateRequest{Prompt: "write file"})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)

	a, err := e.RequestApproval(ctx, CreateApprovalRequest{
		TaskID: tk.ID, Kind: "tool_use",
		Payload: json.RawMessage(`{"tool_name":"Write","input":{"file_path":"/tmp/x","content":"hi"}}`),
	})
	if err != nil || a.Decision != store.DecisionPending {
		t.Fatalf("approval=%+v err=%v", a, err)
	}
	waitStatus(t, e, tk.ID, StatusWaitingApproval, 2*time.Second)

	decided, err := e.Decide(ctx, a.ID, store.DecisionApproved, "web")
	if err != nil || decided.Decision != store.DecisionApproved || decided.DecidedVia == nil || *decided.DecidedVia != "web" {
		t.Fatalf("decided=%+v err=%v", decided, err)
	}
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)

	var sawReq, sawDec bool
	for _, ev := range listEvents(t, st, tk.ID) {
		if ev.Type == "approval_requested" {
			sawReq = true
		}
		if ev.Type == "approval_decided" {
			var p map[string]any
			_ = json.Unmarshal(ev.Payload, &p)
			if _, ok := p["decided_at"].(float64); ok && p["approval_id"] == a.ID && p["decision"] == store.DecisionApproved && p["decided_via"] == "web" {
				sawDec = true
			}
		}
	}
	if !sawReq || !sawDec {
		t.Fatalf("sawReq=%v sawDec=%v", sawReq, sawDec)
	}
}

func TestApprovalExpiryAndDecisionPrecedence(t *testing.T) {
	ctx := context.Background()
	e, _ := testEngine(t, 4, longRunningAdapter())
	base := time.Now()
	now := base
	e.SetClock(func() time.Time { return now })
	e.SetApprovalTTL(100 * time.Millisecond)

	tk := mustCreate(t, e, CreateRequest{Prompt: "p"})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
	reqApproval := func(payload json.RawMessage) store.Approval {
		t.Helper()
		a, err := e.RequestApproval(ctx, CreateApprovalRequest{TaskID: tk.ID, Kind: "tool_use", Payload: payload})
		if err != nil {
			t.Fatal(err)
		}
		return a
	}

	a := reqApproval(json.RawMessage(`{"tool_name":"Bash","input":{"command":"rm -rf /"}}`))
	now = base.Add(200 * time.Millisecond)
	if n, err := e.ExpireStale(ctx); err != nil || n != 1 {
		t.Fatalf("expire=(%d, %v)", n, err)
	}
	if got, _ := e.GetApproval(ctx, a.ID); got.Decision != store.DecisionExpired || got.DecidedVia == nil || *got.DecidedVia != "timeout" {
		t.Fatalf("expired=%+v", got)
	}

	a2 := reqApproval(nil)
	now = time.UnixMilli(a2.CreatedAt).Add(200 * time.Millisecond)
	if waited, err := e.WaitApproval(ctx, a2.ID, 50*time.Millisecond); err != nil || waited.Decision != store.DecisionExpired {
		t.Fatalf("waited=%+v err=%v", waited, err)
	}

	a3 := reqApproval(nil)
	if _, err := e.Decide(ctx, a3.ID, store.DecisionApproved, "web"); err != nil {
		t.Fatal(err)
	}
	if got, err := e.expireApproval(ctx, a3.ID); err != nil || got.Decision != store.DecisionApproved || got.DecidedVia == nil || *got.DecidedVia != "web" {
		t.Fatalf("expire after decide=%+v err=%v", got, err)
	}
}

func TestFollowUpInterruptHandoffAndAccumulation(t *testing.T) {
	ctx := context.Background()
	t.Run("interrupt requeues without cancel error and allows no-session follow-up", func(t *testing.T) {
		ad := hangThenOKAdapter()
		e, st := testEngine(t, 4, ad)
		tk := mustCreate(t, e, CreateRequest{Prompt: "first"})
		waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)

		mustFollowUpWith(t, e, tk.ID, FollowUpRequest{Prompt: "stop and do Y instead", Interrupt: true})
		done := waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		if done.Prompt == "" || ad.startCount() < 2 {
			t.Fatalf("done=%+v starts=%d", done, ad.startCount())
		}
		var sawInterrupt bool
		for _, ev := range listEvents(t, st, tk.ID) {
			var m map[string]any
			_ = json.Unmarshal(ev.Payload, &m)
			if ev.Type == "message" && m["source"] == "interrupt" {
				sawInterrupt = true
			}
			if ev.Type == "error" {
				if msg, _ := m["message"].(string); errorPayloadIsCancel(ev.Payload) || strings.EqualFold(msg, "canceled") {
					t.Fatalf("unexpected cancel error event: %s", ev.Payload)
				}
			}
		}
		if !sawInterrupt {
			t.Fatal("missing interrupt user message")
		}

		now := store.NowMilli()
		const noSessID = "01NOSESS000000000000000001"
		insertTask(t, st, store.Task{ID: noSessID, Status: StatusSucceeded, CreatedAt: now, FinishedAt: &now})
		tNoSess := mustFollowUp(t, e, noSessID, "more")
		if tNoSess.Status != StatusQueued && tNoSess.Status != StatusRunning && tNoSess.Status != StatusSucceeded {
			t.Fatalf("followUp=%+v", tNoSess)
		}
	})

	t.Run("interrupt steer denies pending approval", func(t *testing.T) {
		e, _ := testEngine(t, 4, longRunningAdapter())
		tk := mustCreate(t, e, CreateRequest{Prompt: "write file"})
		waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
		a, err := e.RequestApproval(ctx, CreateApprovalRequest{
			TaskID: tk.ID, Kind: "tool_use", Payload: json.RawMessage(`{"tool_name":"Write"}`),
		})
		if err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, tk.ID, StatusWaitingApproval, 2*time.Second)
		mustFollowUpWith(t, e, tk.ID, FollowUpRequest{Prompt: "stop and do Y", Interrupt: true})
		if denied, _ := e.GetApproval(ctx, a.ID); denied.Decision != store.DecisionDenied || denied.DecidedVia == nil || *denied.DecidedVia != "interrupt" {
			t.Fatalf("denied=%+v", denied)
		}
	})

	t.Run("handoff switches agent and clears session_ref", func(t *testing.T) {
		e, _ := testEngineWithAdapters(t, 4, map[string]adapter.Adapter{
			"claude-code": &fakeAdapter{events: successEvents()},
			"codex":       &fakeAdapter{events: successEvents()},
		})
		tk := mustCreate(t, e, CreateRequest{Prompt: "first"})
		if tk.Agent != "claude-code" {
			t.Fatalf("default agent=%s", tk.Agent)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
		t2 := mustFollowUpWith(t, e, tk.ID, FollowUpRequest{Prompt: "continue", Agent: "codex"})
		if t2.Agent != "codex" || (t2.SessionRef != nil && *t2.SessionRef != "") {
			t.Fatalf("handoff=%+v", t2)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
	})

	t.Run("follow-up accumulates cost, tokens, and monotonic events", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{batches: [][]adapter.Event{successEvents(), successEvents()}})
		tk := mustCreate(t, e, CreateRequest{Prompt: "first"})
		done1 := waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
		evs1 := listEvents(t, st, tk.ID)
		if t2 := mustFollowUp(t, e, tk.ID, "second"); t2.ID != tk.ID {
			t.Fatalf("t2=%+v", t2)
		}
		done2 := waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
		if done2.CostUSD == nil || *done2.CostUSD <= *done1.CostUSD || done2.TokensIn < done1.TokensIn*2 {
			t.Fatalf("done1=%+v done2=%+v", done1, done2)
		}
		evs2 := listEvents(t, st, tk.ID)
		if len(evs2) <= len(evs1) {
			t.Fatalf("events=%d->%d", len(evs1), len(evs2))
		}
		for i := 1; i < len(evs2); i++ {
			if evs2[i].Seq <= evs2[i-1].Seq {
				t.Fatalf("seq not increasing: %d then %d", evs2[i-1].Seq, evs2[i].Seq)
			}
		}
	})

	t.Run("interrupt delivers one guide copy when turn ends mid-write", func(t *testing.T) {
		release := make(chan struct{})
		ad := &fakeAdapter{startFn: func(_ context.Context, _ adapter.TaskSpec, idx int) (adapter.RunHandle, error) {
			ch := make(chan adapter.Event, 8)
			go func() {
				defer close(ch)
				ch <- adapter.Event{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1","subtype":"init"}`)}
				if idx == 0 {
					<-release
				}
				ch <- adapter.Event{Type: "message", Payload: json.RawMessage(`{"role":"assistant","content":[{"type":"text","text":"ok"}],"partial":false}`)}
				ch <- adapter.Event{Type: "result", Payload: json.RawMessage(`{"cost_usd":0.01,"total_cost_usd":0.01,"tokens_in":10,"tokens_out":5,"is_error":false}`)}
			}()
			return &fakeHandle{ch: ch, cancelCh: make(chan struct{})}, nil
		}}
		e, st := testEngine(t, 4, ad)
		entered, releaseWrite := make(chan struct{}), make(chan struct{})
		var once sync.Once
		e.setEventWriter(&hookEventWriter{
			inner: e.eventWriter(),
			onAppend: func(_, typ string, payload json.RawMessage) error {
				if typ == "message" && bytes.Contains(payload, []byte(`"source":"interrupt"`)) {
					once.Do(func() {
						close(entered)
						<-releaseWrite
					})
				}
				return nil
			},
		})
		tk := mustCreate(t, e, CreateRequest{Prompt: "first"})
		waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
		interrupted := make(chan error, 1)
		go func() {
			_, err := e.FollowUpWith(ctx, tk.ID, FollowUpRequest{Prompt: "stop and do Y", Interrupt: true})
			interrupted <- err
		}()
		<-entered
		if e.mu.TryLock() {
			pf, held := e.pendingFollowUp[tk.ID]
			e.mu.Unlock()
			t.Fatalf("pendingFollowUp=%+v held=%v while guide write open", pf, held)
		}
		close(release)
		close(releaseWrite)
		if err := <-interrupted; err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		var copies int
		for _, ev := range listEvents(t, st, tk.ID) {
			var m map[string]any
			if ev.Type == "message" && json.Unmarshal(ev.Payload, &m) == nil && m["source"] == "interrupt" {
				copies++
			}
		}
		if copies != 1 {
			t.Fatalf("interrupt copies=%d want 1", copies)
		}
	})
}

func TestFollowUpOrchestrationContext(t *testing.T) {
	kinAd, claudeAd := &fakeAdapter{events: successEvents()}, &fakeAdapter{events: successEvents()}
	e, _ := testEngineWithAdapters(t, 4, map[string]adapter.Adapter{"kin": kinAd, "claude-code": claudeAd})
	e.SetDefaultAgentFn(func() string { return "kin" })
	tk := mustCreate(t, e, CreateRequest{Agent: "kin", Prompt: "先让 codex 做，@claude 你去做实验，但它不支持这个模型"})
	waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

	plain := mustFollowUp(t, e, tk.ID, "根据刚才结果直接改代码，不要再委派")
	if plan, ok := e.shouldOrchestrate(plain); ok || ParseDelegatePlan(UserTurnPrompt(plain.Prompt), AvailableSet(e.AgentIDs())).HasSubAgents() {
		t.Fatalf("plain follow-up orchestrated: %+v", plan)
	}
	waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)

	claudeAd.resetSpecs()
	withMention := mustFollowUp(t, e, tk.ID, "@claude 来干吧")
	if plan, ok := e.shouldOrchestrate(withMention); !ok || !plan.HasSubAgents() {
		t.Fatalf("expected orchestration for @claude, ok=%v plan=%+v", ok, plan)
	}
	waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
	specs := claudeAd.startedSpecs()
	if len(specs) == 0 || (!strings.Contains(specs[0].Prompt, "不支持") && !strings.Contains(specs[0].Prompt, "Conversation so far:")) || !strings.Contains(specs[0].Prompt, "来干吧") {
		t.Fatalf("worker specs=%+v", specs)
	}
}
