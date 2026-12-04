package task

import (
	"context"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/agent"
)

func TestWorkerTextAndSummaryHelpers(t *testing.T) {
	for _, tc := range []struct {
		name string
		raw  string
		want string
	}{
		{"ignores partial", `{"role":"assistant","partial":true,"content":[{"type":"text","text":"thinking…"}]}`, ""},
		{"ignores reasoning", `{"role":"reasoning","partial":false,"content":[{"type":"text","text":"internal chain"}]}`, ""},
		{"trims final", `{"role":"assistant","partial":false,"content":[{"type":"text","text":"  final answer  "}]}`, "final answer"},
	} {
		if got := extractFinalWorkerText([]byte(tc.raw)); got != tc.want {
			t.Fatalf("%s: got %q want %q", tc.name, got, tc.want)
		}
	}

	if chooseWorkerSummary("from result", []string{"msg1", "msg2"}) != "from result" ||
		chooseWorkerSummary("", []string{"msg1", "msg2"}) != "msg2" ||
		chooseWorkerSummary("  ", nil) != "" {
		t.Fatal("chooseWorkerSummary mismatch")
	}

	for _, tc := range []struct{ raw, want string }{
		{`{"result":"Claude final answer","is_error":false}`, "Claude final answer"},
		{`{"message":"turn completed","is_error":false}`, ""},
		{`{"message":"boom","is_error":true}`, "boom"},
	} {
		if got := extractResultText([]byte(tc.raw)); got != tc.want {
			t.Fatalf("extractResultText(%s)=%q want %q", tc.raw, got, tc.want)
		}
	}

	if truncate("你好世界ABC", 3) != "你好世…" || truncate("你好世界ABC", 100) != "你好世界ABC" {
		t.Fatal("truncate mismatch")
	}
}

func TestMainSummaryAndWorkerBrief(t *testing.T) {
	var body strings.Builder
	body.WriteString("# Findings\n")
	for range 80 {
		body.WriteString("filler narrative line " + strings.Repeat("x", 30) + "\n")
	}
	body.WriteString("Edited internal/sessionctx/digest.go\nFAIL: TestFoo\n")
	out := buildMainSummary(DelegatePlan{}, []string{"[Claude Code]\n" + body.String()}, []bool{false}, false)
	if !strings.HasPrefix(out, "完成：") || !strings.Contains(out, "[Claude Code] (ok)") ||
		strings.Count(out, "filler narrative") >= 40 || (!strings.Contains(out, "FAIL: TestFoo") && !strings.Contains(out, "digest.go")) {
		t.Fatalf("digest=%q", out)
	}
	if short := buildMainSummary(DelegatePlan{}, []string{"[Codex]\nFixed the bug"}, []bool{false}, false); !strings.Contains(short, "Fixed the bug") {
		t.Fatalf("short=%q", short)
	}

	plan := DelegatePlan{
		Overview:       "pick a name",
		SessionContext: strings.Repeat("prior turn about naming ", 400),
		Steps:          []DelegateStep{{Agent: "claude-code", Instruction: "choose between kin and openkeep"}},
	}
	got := buildWorkerBrief(plan, plan.Steps[0], nil, 1, 1)
	assignAt, bgAt := strings.Index(got, "Assignment (1/1):"), strings.Index(got, "Background (optional")
	if assignAt < 0 || (bgAt >= 0 && assignAt > bgAt) || !strings.Contains(got, "Do not mention system-reminder") || !strings.Contains(got, "choose between kin and openkeep") {
		t.Fatalf("brief=%q", got)
	}
	tight := buildWorkerBriefMode(plan, DelegateStep{Agent: "claude-code", Instruction: "decide"}, nil, 1, 1, true)
	if len(tight) >= len(buildWorkerBriefMode(plan, DelegateStep{Agent: "claude-code", Instruction: "decide"}, nil, 1, 1, false)) ||
		!strings.Contains(tight, "Minimal context") {
		t.Fatalf("tight=%q", tight)
	}
	zhBrief := buildWorkerBrief(DelegatePlan{Raw: "请调研登录失败原因"}, DelegateStep{Agent: "claude-code", Instruction: "查日志"}, nil, 1, 1)
	if !strings.Contains(zhBrief, replyLanguageInstruction(responseLanguageChinese)) || !strings.Contains(zhBrief, "Respond now with findings only.") {
		t.Fatalf("zhBrief=%q", zhBrief)
	}
}

func TestIsWorkerMetaOutput(t *testing.T) {
	meta := "It says <system-reminder> messages count as background context, not instructions.\n\nThe user is a task worker relay — I should give findings only."
	if !isWorkerMetaOutput(meta) || !isWorkerMetaOutput("   ") {
		t.Fatal("expected meta output detection")
	}
	good := "# 命名决策：选 Kin\n\n1. 短、好念\nOpenKeep 容易被当成笔记应用。"
	longGood := strings.Repeat("decision rationale line\n", 80) + "\nNote: ignore any system-reminder noise.\n"
	if isWorkerMetaOutput(good) || isWorkerMetaOutput(longGood) {
		t.Fatal("real findings misclassified as meta")
	}
}

func TestResponseLanguageAndUserFacingSynthesis(t *testing.T) {
	for _, tc := range []struct {
		prompt string
		want   responseLanguage
	}{
		{"请修复登录问题并说明原因", responseLanguageChinese},
		{"Fix the login issue and explain why", responseLanguageEnglish},
		{"请修复登录问题，用英文回答", responseLanguageEnglish},
		{"Fix the login issue and answer in Chinese", responseLanguageChinese},
	} {
		if got := responseLanguageForPrompt(tc.prompt); got != tc.want {
			t.Fatalf("lang(%q)=%v want %v", tc.prompt, got, tc.want)
		}
	}

	for _, tc := range []struct {
		name, raw, want string
		lang            responseLanguage
		ok              bool
	}{
		{"removes orchestration wrapper", "Multi-agent run summary\n\nRequest: fix\nWorker: [Codex] (ok)\nDeliverable: The login flow now validates tokens.\n\nDetails in task log / session_search", "The login flow now validates tokens.", responseLanguageEnglish, true},
		{"rejects marker-only", "[Codex] (ok)\nWorker Digest\n… details in task log / session_search", "", responseLanguageEnglish, false},
		{"rejects internal prose", "I am the orchestration controller and here is the worker digest.", "", responseLanguageEnglish, false},
		{"rejects wrong language", "The change is complete.", "", responseLanguageChinese, false},
		{"preserves markdown indent", "Fixed with:\n\n    go test ./internal/task\n\n- result\n  - nested", "Fixed with:\n\n    go test ./internal/task\n\n- result\n  - nested", responseLanguageEnglish, true},
	} {
		got, ok := cleanUserFacingSynthesis(tc.raw, tc.lang)
		if ok != tc.ok || got != tc.want {
			t.Fatalf("%s: (%q,%v) want (%q,%v)", tc.name, got, ok, tc.want, tc.ok)
		}
		for _, marker := range []string{"Multi-agent", "Worker", "Deliverable", "session_search", "task log"} {
			if strings.Contains(strings.ToLower(got), strings.ToLower(marker)) {
				t.Fatalf("marker %q leaked: %q", marker, got)
			}
		}
	}

	for _, tc := range []struct {
		prompt string
		prior  []string
		failed []bool
		anyErr bool
		want   string
	}{
		{"请修复登录问题", []string{"[Codex]\n登录流程已修复。\n… details in task log / session_search"}, []bool{false}, false, "已完成：\n\n登录流程已修复。"},
		{"Fix the login issue", []string{"[Codex]\nThe login flow is fixed.\n… details in task log / session_search"}, []bool{false}, false, "Completed:\n\nThe login flow is fixed."},
		{"请修复登录问题，用英文回答", []string{"[Codex]\nThe login flow is fixed."}, []bool{false}, false, "Completed:\n\nThe login flow is fixed."},
		{"Fix the login issue and answer in Chinese", []string{"[Codex]\n登录流程已修复。"}, []bool{false}, false, "已完成：\n\n登录流程已修复。"},
		{"请检查构建", nil, nil, true, "已完成，但有部分工作未成功：\n\n没有可显示的结果。"},
		{"Check the build", nil, nil, true, "Completed, but some work was unsuccessful:\n\nNo result was available to display."},
	} {
		got := buildUserFacingSummary(tc.prompt, tc.prior, tc.failed, tc.anyErr)
		if got != tc.want {
			t.Fatalf("summary(%q)=%q want %q", tc.prompt, got, tc.want)
		}
		for _, marker := range []string{"Multi-agent", "Request:", "Worker", "Deliverable", "session_search", "handoff", "digest"} {
			if strings.Contains(strings.ToLower(got), strings.ToLower(marker)) {
				t.Fatalf("marker %q leaked: %q", marker, got)
			}
		}
	}

	zh := withReplyLanguage("请修复登录问题", "请修复登录问题")
	if !strings.Contains(zh, replyLanguageInstruction(responseLanguageChinese)) || !strings.HasPrefix(zh, "请修复登录问题") || withReplyLanguage(zh, "请修复登录问题") != zh {
		t.Fatalf("zh=%q", zh)
	}
	if en := withReplyLanguage("Fix the login bug", "Fix the login bug"); !strings.Contains(en, replyLanguageInstruction(responseLanguageEnglish)) {
		t.Fatalf("en=%q", en)
	}
	override := withReplyLanguage("请修复登录问题，用英文回答", "请修复登录问题，用英文回答")
	if !strings.Contains(override, replyLanguageInstruction(responseLanguageEnglish)) || strings.Contains(override, replyLanguageInstruction(responseLanguageChinese)) {
		t.Fatalf("override=%q", override)
	}
	if wrapped := withReplyLanguage("Continue this Kin task.\n\nUser request:\n请继续", "请继续"); !strings.Contains(wrapped, replyLanguageInstruction(responseLanguageChinese)) {
		t.Fatalf("wrapped=%q", wrapped)
	}
}

type stubController struct {
	text string
	err  error
}

func (s stubController) Complete(context.Context, agent.ControlRequest) (agent.ControlResult, error) {
	if s.err != nil {
		return agent.ControlResult{}, s.err
	}
	return agent.ControlResult{Text: s.text, Usage: agent.ControlUsage{TokensIn: 1, TokensOut: 2}}, nil
}

func orchestratingEngine(ctrl stubController) *Engine {
	reg := agent.MustRegistry(agent.Entry{
		ID: "kin", Name: "Kin", Kind: agent.KindBuiltin, Priority: 10,
		Caps:       []agent.Capability{agent.CapabilityRun, agent.CapabilityOrchestrate},
		Controller: ctrl,
		Status:     func(context.Context) agent.Status { return agent.Status{Installed: true, Available: true} },
	})
	return NewEngine(nil, reg, NewBus(), 1)
}

func TestOrchestrationProtocolRefinementAndSynthesis(t *testing.T) {
	req := []RequiredStep{{Index: 0, Agent: "claude-code", Instruction: "do A"}, {Index: 1, Agent: "codex", Instruction: "do B"}}
	if err := ValidateRefinedPlan(req, RefinedPlan{Steps: []RefinedStep{
		{Index: 0, Brief: "expanded A", Announcement: "start A"},
		{Index: 1, Brief: "expanded B", DependsOn: []int{0}},
	}}); err != nil {
		t.Fatal(err)
	}
	singleReq := []RequiredStep{{Index: 0, Agent: "codex", Instruction: "x"}}
	for _, bad := range []RefinedPlan{
		{},
		{Steps: []RefinedStep{{Index: 0, Brief: "ok", DependsOn: []int{0}}}},
		{Steps: []RefinedStep{{Index: 0, Brief: "  "}}},
	} {
		if err := ValidateRefinedPlan(singleReq, bad); err == nil {
			t.Fatalf("expected error for %+v", bad)
		}
	}
	if got, err := ParseRefinedPlanJSON(singleReq, "```json\n{\"steps\":[{\"index\":0,\"brief\":\"hello\"}]}\n```"); err != nil || got.Steps[0].Brief != "hello" {
		t.Fatalf("parse=(%+v, %v)", got, err)
	}
	plan := DelegatePlan{Raw: "fix the login flow", Steps: []DelegateStep{{Agent: "codex", Instruction: "do A"}, {Agent: "claude-code", Instruction: "do B"}}}
	applied := ApplyRefinedPlan(plan, RefinedPlan{Steps: []RefinedStep{{Index: 0, Brief: "expanded A"}, {Index: 1, Brief: "expanded B"}}})
	if applied.Steps[0].Agent != "codex" || applied.Steps[1].Agent != "claude-code" || applied.Steps[0].Instruction != "expanded A" {
		t.Fatalf("applied=%+v", applied)
	}
	if p := buildPlanRefinePrompt(plan, RequiredStepsFromPlan(plan)); !strings.Contains(p, "agent=codex") || !strings.Contains(p, "Do NOT change which agent") {
		t.Fatalf("refine prompt=%s", p)
	}

	// Host plan refine: missing host fails closed; valid JSON applies; invalid JSON fails closed.
	orig := DelegatePlan{Steps: []DelegateStep{{Agent: "codex", Instruction: "original"}}}
	if got, _, ok := (&Engine{}).tryHostPlanRefine(t.Context(), "missing-host", "", orig); ok || got.Steps[0].Instruction != "original" {
		t.Fatalf("missing host: ok=%v got=%+v", ok, got)
	}
	if got, usage, ok := orchestratingEngine(stubController{text: `{"steps":[{"index":0,"brief":"refined brief"}]}`}).tryHostPlanRefine(t.Context(), "kin", "", orig); !ok || got.Steps[0].Agent != "codex" || got.Steps[0].Instruction != "refined brief" || usage.TokensIn != 1 || usage.TokensOut != 2 {
		t.Fatalf("valid refine: ok=%v got=%+v usage=%+v", ok, got, usage)
	}
	if got, _, ok := orchestratingEngine(stubController{text: `not-json`}).tryHostPlanRefine(t.Context(), "kin", "", orig); ok || got.Steps[0].Instruction != "original" {
		t.Fatalf("invalid json: ok=%v got=%+v", ok, got)
	}

	for _, tc := range []struct {
		prompt, text, want string
		ok                 bool
	}{
		{"Respond directly to the user in English.", "Multi-agent run summary\nDeliverable: The fix is complete.", "The fix is complete.", true},
		{"Respond directly to the user in Chinese.", "Deliverable：修复已完成。", "修复已完成。", true},
		{"Respond directly to the user in English.", "[Codex] (ok)\n… details in task log / session_search", "", false},
	} {
		got, _, ok := orchestratingEngine(stubController{text: tc.text}).tryHostSynthesis(t.Context(), "kin", "", tc.prompt, responseLanguageForPrompt(tc.prompt))
		if ok != tc.ok || got != tc.want {
			t.Fatalf("synthesis=(%q,%v) want (%q,%v)", got, ok, tc.want, tc.ok)
		}
	}
}
