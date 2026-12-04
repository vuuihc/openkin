package task

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/provider"
)

func routingEngine(t *testing.T, defaultHost string, codexAd, workerAd *fakeAdapter) *Engine {
	t.Helper()
	if codexAd == nil {
		codexAd = &fakeAdapter{events: successEvents()}
	}
	if workerAd == nil {
		workerAd = &fakeAdapter{events: successEvents()}
	}
	e, _ := testEngineWithAdapters(t, 4, map[string]adapter.Adapter{
		"codex":       codexAd,
		"kin":         &fakeAdapter{events: successEvents()},
		"claude-code": workerAd,
	})
	e.SetDefaultAgentFn(func() string { return defaultHost })
	return e
}

func TestHostRoutingAndMentionDirectTurns(t *testing.T) {
	ctx := context.Background()
	t.Run("delegation preserves configured and session host", func(t *testing.T) {
		e := routingEngine(t, "codex", nil, nil)
		tk, err := e.Create(ctx, CreateRequest{Cwd: "/tmp", Prompt: "@claude-code inspect the failing test"})
		if err != nil {
			t.Fatal(err)
		}
		if tk.Agent != "codex" {
			t.Fatalf("agent=%q want codex", tk.Agent)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

		tk2 := mustCreate(t, e, CreateRequest{Agent: "codex", Prompt: "first turn"})
		waitStatus(t, e, tk2.ID, StatusSucceeded, 2*time.Second)
		fu, err := e.FollowUp(ctx, tk2.ID, "@claude-code inspect the failing test")
		if err != nil || fu.Agent != "codex" {
			t.Fatalf("fu=%+v err=%v", fu, err)
		}
		waitStatus(t, e, tk2.ID, StatusSucceeded, 3*time.Second)
	})

	t.Run("mention of session host stays direct turn and keeps resume", func(t *testing.T) {
		e := routingEngine(t, "codex", nil, nil)
		direct := mustCreate(t, e, CreateRequest{Agent: "codex", Prompt: "@codex inspect the failing test"})
		if plan, ok := e.shouldOrchestrate(direct); ok || direct.Agent != "codex" {
			t.Fatalf("direct orchestrated: ok=%v plan=%+v", ok, plan)
		}
		done := waitStatus(t, e, direct.ID, StatusSucceeded, 2*time.Second)
		if done.SessionRef == nil || *done.SessionRef == "" {
			t.Fatal("missing session ref")
		}
		wantRef := *done.SessionRef

		fu, err := e.FollowUp(ctx, direct.ID, "@codex continue the same work")
		if err != nil || fu.Agent != "codex" || fu.SessionRef == nil || *fu.SessionRef != wantRef {
			t.Fatalf("fu=%+v err=%v", fu, err)
		}
		if plan, ok := e.shouldOrchestrate(fu); ok {
			t.Fatalf("resumed host mention orchestrated: %+v", plan)
		}
		evs, _ := e.Events(ctx, direct.ID, 0)
		var sawGuide bool
		for i := len(evs) - 1; i >= 0; i-- {
			var p map[string]any
			if evs[i].Type == "message" && json.Unmarshal(evs[i].Payload, &p) == nil && p["role"] == "user" {
				sawGuide = p["source"] == "follow_up"
				break
			}
		}
		if !sawGuide {
			t.Fatal("follow-up user guide missing")
		}
		waitStatus(t, e, direct.ID, StatusSucceeded, 2*time.Second)
	})

	t.Run("worker retry message uses session host speaker", func(t *testing.T) {
		worker := &fakeAdapter{events: []adapter.Event{
			{Type: "task_started", Payload: json.RawMessage(`{"session_id":"worker"}`)},
			{Type: "message", Payload: json.RawMessage(`{"role":"assistant","content":[{"type":"text","text":"I am a task worker; reply with findings only."}],"partial":false}`)},
			{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)},
		}}
		e := routingEngine(t, "codex", nil, worker)
		tk, err := e.Create(ctx, CreateRequest{Cwd: "/tmp", Prompt: "@claude-code inspect the failing test"})
		if err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, tk.ID, StatusFailed, 3*time.Second)
		evs, _ := e.Events(ctx, tk.ID, 0)
		var found bool
		for _, ev := range evs {
			var p map[string]any
			if ev.Type != "message" || json.Unmarshal(ev.Payload, &p) != nil {
				continue
			}
			content, _ := p["content"].([]any)
			if len(content) > 0 {
				if text, _ := content[0].(map[string]any)["text"].(string); strings.Contains(text, "retrying once") {
					if p["speaker"] != "codex" {
						t.Fatalf("speaker=%v want codex", p["speaker"])
					}
					found = true
				}
			}
		}
		if !found {
			t.Fatal("worker retry message missing")
		}
	})
}

func TestModelSwitchAndRoleSplitRouting(t *testing.T) {
	ctx := context.Background()
	t.Run("same-agent model switch orchestrates while bare mention stays direct", func(t *testing.T) {
		ad := &fakeAdapter{events: successEvents()}
		e := routingEngine(t, "claude-code", nil, ad)
		opus := "claude-opus-4-8"
		tk := mustCreate(t, e, CreateRequest{Prompt: "plan only", Model: &opus})
		waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)

		bare, err := e.FollowUp(ctx, tk.ID, "@claude-code continue without model switch")
		if err != nil {
			t.Fatal(err)
		}
		if plan, ok := e.shouldOrchestrate(bare); ok {
			t.Fatalf("bare mention orchestrated: %+v", plan)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)

		ad.resetSpecs()
		switched, err := e.FollowUp(ctx, tk.ID, "@claude-code[haiku] implement the plan")
		if err != nil || switched.Agent != "claude-code" {
			t.Fatalf("switched=%+v err=%v", switched, err)
		}
		if plan, ok := e.shouldOrchestrate(switched); !ok || len(plan.Steps) != 1 || plan.Steps[0].Model == "" {
			t.Fatalf("expected orchestration: ok=%v plan=%+v", ok, plan)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
		specs := ad.startedSpecs()
		if len(specs) == 0 || specs[len(specs)-1].Model != "claude-haiku-4-5" || specs[len(specs)-1].Agent != "claude-code" {
			t.Fatalf("specs=%+v", specs)
		}
	})

	t.Run("follow-up model updates task and clears session_ref", func(t *testing.T) {
		ad := &fakeAdapter{events: successEvents()}
		e := routingEngine(t, "claude-code", nil, ad)
		opus := "claude-opus-4-8"
		tk := mustCreate(t, e, CreateRequest{Prompt: "first", Model: &opus})
		waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
		ad.resetSpecs()

		haiku := "haiku"
		fu, err := e.FollowUpWith(ctx, tk.ID, FollowUpRequest{Prompt: "now execute cheaply", Model: &haiku})
		if err != nil || fu.Model == nil || *fu.Model != "haiku" || (fu.SessionRef != nil && *fu.SessionRef != "") {
			t.Fatalf("fu=%+v err=%v", fu, err)
		}
		waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
		specs := ad.startedSpecs()
		if len(specs) == 0 || specs[len(specs)-1].Model != "haiku" {
			t.Fatalf("specs=%+v", specs)
		}
	})

	t.Run("bare task role split orchestrates planner and executor tiers", func(t *testing.T) {
		ad := &fakeAdapter{events: successEvents()}
		e := routingEngine(t, "claude-code", nil, ad)
		e.SetTitleResolver(func(context.Context) (provider.Client, provider.Config, error) {
			return &stubProviderClient{content: `{"global":"","per_agent":{},"planner_tier":"smart","executor_tier":"fast"}`},
				provider.Config{Model: "m", BaseURL: "http://x", APIKey: "k"}, nil
		})
		tk := mustCreate(t, e, CreateRequest{Prompt: "用聪明的模型做计划，用便宜的模型执行：修登录 bug"})
		waitStatus(t, e, tk.ID, StatusSucceeded, 4*time.Second)
		var foundPlan, foundExec bool
		for _, s := range ad.startedSpecs() {
			foundPlan = foundPlan || s.Model == "claude-opus-4-8"
			foundExec = foundExec || s.Model == "claude-haiku-4-5"
		}
		if !foundPlan || !foundExec {
			t.Fatalf("expected plan+exec models in %+v", ad.startedSpecs())
		}
	})
}
