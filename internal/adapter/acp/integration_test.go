package acp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
)

func messageTexts(t *testing.T, events []adapter.Event) (out []string) {
	t.Helper()
	for _, ev := range events {
		if ev.Type != "message" {
			continue
		}
		for _, item := range payloadOf(t, ev)["content"].([]any) {
			if block, ok := item.(map[string]any); ok {
				out = append(out, block["text"].(string))
			}
		}
	}
	return out
}

func messagePayload(t *testing.T, events []adapter.Event, want string) map[string]any {
	t.Helper()
	for _, ev := range events {
		if ev.Type != "message" {
			continue
		}
		p := payloadOf(t, ev)
		for _, item := range p["content"].([]any) {
			if b, ok := item.(map[string]any); ok && b["text"] == want {
				return p
			}
		}
	}
	t.Fatalf("no message with text %q", want)
	return nil
}

func TestATurnSpeaksACPOverStdio(t *testing.T) {
	a := newAgent(t, "updates", nil)
	events := a.run(t, adapter.TaskSpec{Execution: adapter.ExecutionRef{ID: "exec-1", Agent: "acp"}})

	initReq := a.log.inbound(t, methodInitialize)
	if len(initReq) != 1 || len(initReq[0].ID) == 0 {
		t.Fatalf("initialize=%v", initReq)
	}
	var params struct {
		JSONRPC            string         `json:"jsonrpc"`
		ProtocolVersion    int            `json:"protocolVersion"`
		ClientCapabilities map[string]any `json:"clientCapabilities"`
		ClientInfo         struct {
			Name, Version string
		} `json:"clientInfo"`
	}
	_ = json.Unmarshal([]byte(initReq[0].raw), &params)
	_ = json.Unmarshal(initReq[0].Params, &params)
	sessCap, _ := params.ClientCapabilities["session"].(map[string]any)
	if params.JSONRPC != jsonRPCVersion || params.ProtocolVersion != protocolVersion ||
		params.ClientInfo.Name != clientName || params.ClientInfo.Version != "test" ||
		sessCap["compaction"] != true {
		t.Fatalf("handshake=%+v", params)
	}
	for _, capName := range []string{"fs", "terminal"} {
		if params.ClientCapabilities[capName] != nil || sessCap[capName] != nil {
			t.Fatalf("unexpected capability %s in %v", capName, params.ClientCapabilities)
		}
	}

	newSess := a.log.inbound(t, methodSessionNew)
	var sp struct {
		Cwd        string `json:"cwd"`
		McpServers []any  `json:"mcpServers"`
	}
	if len(newSess) != 1 || json.Unmarshal(newSess[0].Params, &sp) != nil || sp.Cwd == "" || sp.McpServers == nil {
		t.Fatalf("session/new=%v", newSess)
	}
	if len(a.log.inbound(t, methodSessionPrompt)) != 1 {
		t.Fatalf("expected 1 session/prompt")
	}

	gotTypes := eventTypesOf(events)
	for _, want := range []string{"task_started", "message", "tool_use", "tool_result", "plan", "notice", "raw_output", "result"} {
		if !slices.Contains(gotTypes, want) {
			t.Fatalf("missing %s in %v", want, gotTypes)
		}
	}
	if started, ok := adapter.ParseStarted(findEvent(t, events, "task_started").Payload); !ok || started.SessionRef != "sess-1" {
		t.Fatalf("started=%+v", started)
	}
	if texts := messageTexts(t, events); len(texts) != 2 || texts[0] != "working on it" || texts[1] != "considering" {
		t.Fatalf("texts=%q", texts)
	}
	if thought := messagePayload(t, events, "considering"); thought["role"] != "reasoning" || thought["phase"] != "progress" {
		t.Fatalf("thought=%v", thought)
	}
	if tu := payloadOf(t, findEvent(t, events, "tool_use")); tu["tool_use_id"] != "tool-1" || tu["name"] != "Read file" {
		t.Fatalf("tool_use=%v", tu)
	}
	if tr := payloadOf(t, findEvent(t, events, "tool_result")); tr["output"] != "file body" {
		t.Fatalf("tool_result=%v", tr)
	}
	res := payloadOf(t, findEvent(t, events, "result"))
	if res["is_error"] != false || res["stop_reason"] != stopEndTurn {
		t.Fatalf("result=%v", res)
	}
	for _, k := range []string{"input_tokens", "output_tokens", "tokens_in", "tokens_out", "cache_read_tokens", "reasoning_output_tokens", "cost_usd"} {
		if res[k] != nil {
			t.Fatalf("result leaked accounting field %s=%v", k, res[k])
		}
	}
	var reported map[string]any
	for _, ev := range events {
		if ev.Type == "notice" && noticeTitle(t, ev) == "usage reported" {
			reported = payloadOf(t, ev)
		}
	}
	if reported == nil || reported["reported_input_tokens"] != float64(11) ||
		reported["reported_output_tokens"] != float64(5) || reported["reported_total_tokens"] != float64(18) ||
		reported["reported_cache_read_tokens"] != float64(2) || reported["reported_reasoning_tokens"] != float64(1) ||
		!strings.Contains(reported["message"].(string), "records nothing") {
		t.Fatalf("reported usage notice=%v", reported)
	}
	if raw := payloadOf(t, findEvent(t, events, "raw_output")); !strings.Contains(raw["line"].(string), "not JSON") {
		t.Fatalf("raw=%v", raw)
	}
}

func TestSessionLoadAndModelSelection(t *testing.T) {
	for _, tc := range []struct {
		name, mode, wantSess, wantNoticeTitle string
		wantLoads, wantNews                   int
		noEarlierText                         bool
	}{
		{"load with replay skipped", "load_replay", "sess-earlier", "", 1, 0, true},
		{"load without replay warns", "load_silent", "sess-earlier", "without replay", 1, 0, false},
		{"no_load falls back to new", "no_load", "sess-1", "session not reloaded", 0, 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := newAgent(t, tc.mode, nil)
			events := a.run(t, adapter.TaskSpec{SessionRef: "sess-earlier"})
			if len(a.log.inbound(t, methodSessionLoad)) != tc.wantLoads || len(a.log.inbound(t, methodSessionNew)) != tc.wantNews || len(a.log.inbound(t, methodSessionPrompt)) != 1 {
				t.Fatalf("loads=%d news=%d", len(a.log.inbound(t, methodSessionLoad)), len(a.log.inbound(t, methodSessionNew)))
			}
			if started, ok := adapter.ParseStarted(findEvent(t, events, "task_started").Payload); !ok || started.SessionRef != tc.wantSess {
				t.Fatalf("started=%+v", started)
			}
			if tc.noEarlierText {
				for _, txt := range messageTexts(t, events) {
					if strings.Contains(txt, "earlier") {
						t.Fatalf("replay leaked into transcript: %q", txt)
					}
				}
			}
			if tc.wantNoticeTitle != "" {
				found := false
				for _, ev := range events {
					if ev.Type == "notice" && strings.Contains(noticeTitle(t, ev), tc.wantNoticeTitle) {
						found = true
					}
				}
				if !found {
					t.Fatalf("missing notice %q in %v", tc.wantNoticeTitle, eventTypesOf(events))
				}
			}
			_ = findEvent(t, events, "result")
		})
	}

	t.Run("offered model selected before prompt", func(t *testing.T) {
		a := newAgent(t, "updates", nil)
		events := a.run(t, adapter.TaskSpec{Model: "fast"})
		set := a.log.inbound(t, methodSetConfigOption)
		var p setConfigOptionParams
		if len(set) != 1 || json.Unmarshal(set[0].Params, &p) != nil || p.ConfigID != "model" || p.Value != "fast" || p.SessionID != "sess-1" {
			t.Fatalf("set_config=%v", set)
		}
		methods := a.log.methods(t)
		if slices.Index(methods, methodSetConfigOption) > slices.Index(methods, methodSessionPrompt) {
			t.Fatalf("order=%v", methods)
		}
		if started, _ := adapter.ParseStarted(findEvent(t, events, "task_started").Payload); started.Model != "fast" {
			t.Fatalf("started=%+v", started)
		}
	})

	t.Run("unknown model refused", func(t *testing.T) {
		a := newAgent(t, "updates", nil)
		events := a.run(t, adapter.TaskSpec{Model: "ghost"})
		if len(a.log.inbound(t, methodSetConfigOption)) != 0 || len(a.log.inbound(t, methodSessionPrompt)) != 0 {
			t.Fatalf("prompt ran with unknown model")
		}
		if msg, _ := payloadOf(t, findEvent(t, events, "error"))["message"].(string); !strings.Contains(msg, "ghost") {
			t.Fatalf("error=%q", msg)
		}
	})
}

func TestPermissionModesAndAutoApprove(t *testing.T) {
	standardModes := map[string]string{
		adapter.PermissionDefault:     "default",
		adapter.PermissionAcceptEdits: "acceptEdits",
		adapter.PermissionYOLO:        "bypassPermissions",
	}
	for _, tc := range []struct{ kin, rung string }{
		{adapter.PermissionDefault, "default"},
		{adapter.PermissionAcceptEdits, "acceptEdits"},
		{adapter.PermissionYOLO, "bypassPermissions"},
	} {
		t.Run("select/"+tc.kin, func(t *testing.T) {
			a := newAgent(t, "updates", func(ad *Adapter) { ad.Modes = standardModes })
			events := a.run(t, adapter.TaskSpec{PermissionMode: tc.kin})
			reqs := a.log.inbound(t, methodSessionSetMode)
			var p setModeParams
			if len(reqs) != 1 || json.Unmarshal(reqs[0].Params, &p) != nil || p.ModeID != tc.rung || p.SessionID != "sess-1" {
				t.Fatalf("set_mode=%v", reqs)
			}
			methods := a.log.methods(t)
			if slices.Index(methods, methodSessionSetMode) > slices.Index(methods, methodSessionPrompt) {
				t.Fatalf("order=%v", methods)
			}
			for _, ev := range events {
				if ev.Type == "notice" && noticeTitle(t, ev) == "permission mode not applied" {
					t.Fatalf("unexpected notice: %s", ev.Payload)
				}
			}
		})
	}

	for _, tc := range []struct {
		name, mode, errSub string
		method             string
	}{
		{"unoffered mode ladder", "updates", "default, acceptEdits, bypassPermissions", methodSessionSetMode},
		{"unoffered config ladder", "config_mode", "normal, auto-high", methodSetConfigOption},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := newAgent(t, tc.mode, func(ad *Adapter) { ad.Modes = map[string]string{adapter.PermissionYOLO: "agent-full-access"} })
			events := a.run(t, adapter.TaskSpec{PermissionMode: adapter.PermissionYOLO})
			if len(a.log.inbound(t, tc.method)) != 0 || len(a.log.inbound(t, methodSessionPrompt)) != 0 {
				t.Fatalf("turned ran despite unoffered rung")
			}
			if msg, _ := payloadOf(t, findEvent(t, events, "error"))["message"].(string); !strings.Contains(msg, tc.errSub) {
				t.Fatalf("error=%q", msg)
			}
		})
	}

	t.Run("no ladder warns and runs", func(t *testing.T) {
		a := newAgent(t, "no_modes", func(ad *Adapter) { ad.Modes = map[string]string{adapter.PermissionYOLO: "agent-full-access"} })
		events := a.run(t, adapter.TaskSpec{PermissionMode: adapter.PermissionYOLO})
		if len(a.log.inbound(t, methodSessionSetMode)) != 0 || len(a.log.inbound(t, methodSessionPrompt)) != 1 {
			t.Fatalf("prompt/set_mode mismatch")
		}
		var said string
		for _, ev := range events {
			if ev.Type == "notice" && payloadOf(t, ev)["mode"] == adapter.PermissionYOLO {
				said, _ = payloadOf(t, ev)["message"].(string)
			}
		}
		if !strings.Contains(said, "agent-full-access") || !strings.Contains(said, "publishes no mode ladder") {
			t.Fatalf("notice=%q", said)
		}
	})

	t.Run("rejected set_mode stops turn", func(t *testing.T) {
		a := newAgent(t, "reject_set_mode", func(ad *Adapter) { ad.Modes = map[string]string{adapter.PermissionDefault: "default"} })
		events := a.run(t, adapter.TaskSpec{})
		if len(a.log.inbound(t, methodSessionSetMode)) != 1 || len(a.log.inbound(t, methodSessionPrompt)) != 0 {
			t.Fatalf("expected set_mode without prompt")
		}
		msg, _ := payloadOf(t, findEvent(t, events, "error"))["message"].(string)
		for _, want := range []string{`"default" mode`, `"default" rung`, "mode not supported"} {
			if !strings.Contains(msg, want) {
				t.Fatalf("error=%q missing %q", msg, want)
			}
		}
	})

	t.Run("config option mode selection", func(t *testing.T) {
		a := newAgent(t, "config_mode", func(ad *Adapter) { ad.Modes = map[string]string{adapter.PermissionDefault: "normal"} })
		a.run(t, adapter.TaskSpec{})
		reqs := a.log.inbound(t, methodSetConfigOption)
		var p setConfigOptionParams
		if len(reqs) != 1 || json.Unmarshal(reqs[0].Params, &p) != nil || p.ConfigID != "autonomy_level" || p.Value != "normal" {
			t.Fatalf("set_config=%v", reqs)
		}
	})

	t.Run("unattended notice", func(t *testing.T) {
		a := newAgent(t, "updates", func(ad *Adapter) { ad.Unattended = true })
		events := a.run(t, adapter.TaskSpec{PermissionMode: adapter.PermissionYOLO})
		var sawUnattended bool
		for _, ev := range events {
			if ev.Type != "notice" {
				continue
			}
			if noticeTitle(t, ev) == "agent does not ask" {
				sawUnattended = true
			} else if noticeTitle(t, ev) == "permission mode not applied" {
				t.Fatalf("unexpected unmapped notice: %s", ev.Payload)
			}
		}
		if !sawUnattended {
			t.Fatalf("missing unattended notice: %v", eventTypesOf(events))
		}
	})

	for _, tc := range []struct {
		mode     string
		wantSaid bool
	}{
		{adapter.PermissionYOLO, true}, {adapter.PermissionAcceptEdits, true}, {adapter.PermissionDefault, false}, {"", false},
	} {
		t.Run("unmapped/"+tc.mode, func(t *testing.T) {
			events := newAgent(t, "updates", nil).run(t, adapter.TaskSpec{PermissionMode: tc.mode})
			var said map[string]any
			for _, ev := range events {
				if ev.Type == "notice" && payloadOf(t, ev)["mode"] != nil {
					said = payloadOf(t, ev)
				}
			}
			if tc.wantSaid && (said == nil || !strings.Contains(said["message"].(string), "not applied")) {
				t.Fatalf("expected unapplied notice, got %v", said)
			}
			if !tc.wantSaid && said != nil {
				t.Fatalf("unexpected notice: %v", said)
			}
		})
	}

	t.Run("AutoApprovesAll", func(t *testing.T) {
		for _, tc := range []struct {
			cfg   PluginConfig
			modes map[string]bool
		}{
			{
				PluginConfig{ID: "a1", Name: "A1"},
				map[string]bool{adapter.PermissionDefault: false, "": false, adapter.PermissionAcceptEdits: true, adapter.PermissionYOLO: true, "bypass": true},
			},
			{
				PluginConfig{ID: "a2", Name: "A2", Modes: standardModes},
				map[string]bool{adapter.PermissionDefault: false, adapter.PermissionAcceptEdits: false, adapter.PermissionYOLO: true},
			},
			{
				PluginConfig{ID: "a3", Name: "A3", Unattended: true},
				map[string]bool{adapter.PermissionDefault: true, adapter.PermissionAcceptEdits: true, adapter.PermissionYOLO: true},
			},
			{
				PluginConfig{ID: "a4", Name: "A4", Modes: map[string]string{adapter.PermissionDefault: "normal", adapter.PermissionAcceptEdits: "auto-low"}, AcceptEditsBypasses: true},
				map[string]bool{adapter.PermissionDefault: false, adapter.PermissionAcceptEdits: true},
			},
		} {
			reg, err := NewPluginFactory(tc.cfg).Open(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			for mode, want := range tc.modes {
				if got := adapter.AutoApprovesAll(reg.Runner, mode); got != want {
					t.Fatalf("%s mode=%q got %v want %v", tc.cfg.ID, mode, got, want)
				}
			}
		}
	})
}

func TestPermissionsAndSubagent(t *testing.T) {
	t.Run("subagent sidechain", func(t *testing.T) {
		events := newAgent(t, "subagent", nil).run(t, adapter.TaskSpec{})
		msg := messagePayload(t, events, "looking into it")
		tu := payloadOf(t, findEvent(t, events, "tool_use"))
		if msg["sidechain"] != true || msg["phase"] != messagePhaseProgress || msg["parent_tool_use_id"] != "tool-parent" ||
			tu["sidechain"] != true || tu["parent_tool_use_id"] != "tool-parent" {
			t.Fatalf("msg=%v tool=%v", msg, tu)
		}
	})

	for _, tc := range []struct {
		decision, wantOpt string
		wantErr           bool
	}{
		{"approved", "allow-once", false},
		{"denied", "reject-once", true},
		{"expired", "", true},
	} {
		t.Run("inbox/"+tc.decision, func(t *testing.T) {
			inbox := newFakeInbox(t, tc.decision)
			a := newAgent(t, "permission", applyInbox(inbox))
			events := a.run(t, adapter.TaskSpec{Execution: adapter.ExecutionRef{ID: "exec-1", Agent: "acp"}})
			var resp struct {
				Result struct {
					Outcome struct{ Outcome, OptionID string } `json:"outcome"`
				} `json:"result"`
			}
			if err := json.Unmarshal([]byte(a.log.replyTo(t, "perm-1")), &resp); err != nil {
				t.Fatal(err)
			}
			out := resp.Result.Outcome
			if (tc.wantOpt == "" && out.Outcome != "cancelled") || (tc.wantOpt != "" && (out.Outcome != "selected" || out.OptionID != tc.wantOpt)) {
				t.Fatalf("outcome=%+v want %q", out, tc.wantOpt)
			}
			for _, ev := range events {
				if ev.Type == "approval_requested" || (ev.Type == "notice" && noticeTitle(t, ev) == "permission") {
					t.Fatalf("duplicate permission event: %s", ev.Payload)
				}
			}
			if payloadOf(t, findEvent(t, events, "result"))["is_error"] != tc.wantErr {
				t.Fatalf("result=%v", payloadOf(t, findEvent(t, events, "result")))
			}
		})
	}

	t.Run("no inbox cancels", func(t *testing.T) {
		a := newAgent(t, "permission", nil)
		events := a.run(t, adapter.TaskSpec{})
		if !strings.Contains(a.log.replyTo(t, "perm-1"), `"outcome":"cancelled"`) {
			t.Fatalf("reply=%s", a.log.replyTo(t, "perm-1"))
		}
		var msg string
		for _, ev := range events {
			if ev.Type == "notice" && noticeTitle(t, ev) == "permission" {
				msg, _ = payloadOf(t, ev)["message"].(string)
			}
		}
		if !strings.Contains(msg, "Write file") || !strings.Contains(msg, "cancelled") {
			t.Fatalf("permission notice=%q", msg)
		}
	})

	t.Run("no allow option skips inbox", func(t *testing.T) {
		var creates atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			creates.Add(1)
			http.NotFound(w, nil)
		}))
		t.Cleanup(srv.Close)
		a := newAgent(t, "permission_no_allow", func(ad *Adapter) { ad.DaemonURL = srv.URL; ad.Token = "t" })
		events := a.run(t, adapter.TaskSpec{})
		if !strings.Contains(a.log.replyTo(t, "perm-1"), `"optionId":"reject-once"`) || creates.Load() != 0 {
			t.Fatalf("creates=%d reply=%s", creates.Load(), a.log.replyTo(t, "perm-1"))
		}
		var msg string
		for _, ev := range events {
			if ev.Type == "approval_requested" {
				t.Fatalf("unexpected approval_requested")
			}
			if ev.Type == "notice" && noticeTitle(t, ev) == "permission" {
				msg, _ = payloadOf(t, ev)["message"].(string)
			}
		}
		if !strings.Contains(msg, "Write file") || !strings.Contains(msg, "reject-once") {
			t.Fatalf("notice=%q", msg)
		}
	})
}

func TestCancelAndFailureModes(t *testing.T) {
	t.Run("cancel open question then sigterm", func(t *testing.T) {
		const grace = 80 * time.Millisecond
		inbox := newFakeInbox(t, "")
		a := newAgent(t, "cancel", func(ad *Adapter) {
			applyInbox(inbox)(ad)
			ad.CancelGrace = grace
			ad.KillGrace = 2 * time.Second
		})
		h := a.start(t, adapter.TaskSpec{})
		a.log.waitFor(t, "READY")
		started := time.Now()
		if err := h.Cancel(); err != nil {
			t.Fatal(err)
		}
		events := collectEvents(t, h)
		if time.Since(started) < grace {
			t.Fatalf("killed before grace %v", grace)
		}
		logged := a.log.read(t)
		cancelAt, ansAt, termAt := strings.Index(logged, `"method":"session/cancel"`), strings.Index(logged, `"id":"perm-1"`), strings.Index(logged, "\nTERM")
		if cancelAt < 0 || ansAt < 0 || termAt < 0 || cancelAt > ansAt || ansAt > termAt {
			t.Fatalf("bad cancel order:\n%s", logged)
		}
		if !strings.Contains(a.log.replyTo(t, "perm-1"), `"outcome":"cancelled"`) || len(events) == 0 {
			t.Fatalf("events=%v", eventTypesOf(events))
		}
		for _, ev := range events {
			if ev.Type == "error" || ev.Type == "result" {
				t.Fatalf("unexpected terminal event: %v", eventTypesOf(events))
			}
		}
	})

	t.Run("cancel before session exists", func(t *testing.T) {
		a := newAgent(t, "slow_session", func(ad *Adapter) {
			ad.CancelGrace = 50 * time.Millisecond
			ad.KillGrace = 1500 * time.Millisecond
		})
		h := a.start(t, adapter.TaskSpec{})
		a.log.waitFor(t, "NEW")
		_ = h.Cancel()
		collectEvents(t, h)
		if len(a.log.inbound(t, methodSessionPrompt)) != 0 || len(a.log.inbound(t, methodSessionCancel)) != 0 {
			t.Fatalf("log:\n%s", a.log.read(t))
		}
	})

	t.Run("cancel after exit and empty version", func(t *testing.T) {
		a := newAgent(t, "updates", func(ad *Adapter) {
			ad.Version = ""
			ad.CancelGrace = 20 * time.Millisecond
			ad.KillGrace = 20 * time.Millisecond
		})
		h := a.start(t, adapter.TaskSpec{})
		events := collectEvents(t, h)
		_ = findEvent(t, events, "result")
		if err := h.Cancel(); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("agent stops cancelled", func(t *testing.T) {
		events := newAgent(t, "stops_cancelled", nil).run(t, adapter.TaskSpec{})
		res := payloadOf(t, findEvent(t, events, "result"))
		if msg, _ := res["error"].(string); res["is_error"] != true || res["stop_reason"] != "cancelled" || msg == "" {
			t.Fatalf("result=%v", res)
		}
	})

	t.Run("dies mid turn", func(t *testing.T) {
		h := newAgent(t, "die_mid_turn", nil).start(t, adapter.TaskSpec{})
		events := collectEvents(t, h)
		if msg, _ := payloadOf(t, findEvent(t, events, "error"))["message"].(string); !strings.Contains(msg, "exited") {
			t.Fatalf("error=%q", msg)
		}
		if code := h.(interface{ ExitCode() *int }).ExitCode(); code == nil || *code != 7 {
			t.Fatalf("exitCode=%v", code)
		}
	})

	t.Run("unsupported protocol version", func(t *testing.T) {
		a := newAgent(t, "speak_v2", nil)
		events := a.run(t, adapter.TaskSpec{})
		msg, _ := payloadOf(t, findEvent(t, events, "error"))["message"].(string)
		if !strings.Contains(msg, "version 2") || !strings.Contains(msg, "speaks 1") || len(a.log.inbound(t, methodSessionNew)) != 0 {
			t.Fatalf("msg=%q", msg)
		}
	})

	t.Run("provider key rejected and missing binary", func(t *testing.T) {
		a := newAgent(t, "updates", nil)
		_, err := a.adapter.Start(context.Background(), adapter.TaskSpec{
			ID: "t1", Agent: "acp", Cwd: t.TempDir(), Prompt: "hi",
			ProviderCfg: &adapter.ProviderConfig{Kind: "openai-compatible", APIKey: "sk-secret"},
		})
		if err == nil || !strings.Contains(err.Error(), "authentication") || a.log.read(t) != "" {
			t.Fatalf("err=%v log=%q", err, a.log.read(t))
		}
		if _, err := exec.LookPath("kin-there-is-no-such-agent"); err != nil {
			if _, err := (&Adapter{Binary: "kin-there-is-no-such-agent"}).Start(context.Background(), adapter.TaskSpec{ID: "t1", Prompt: "hi"}); err == nil {
				t.Fatal("expected missing binary error")
			}
		}
	})
}
