package task

import (
	"strings"
	"testing"
)

func TestParseDelegatePlan(t *testing.T) {
	full := map[string]bool{"kin": true, "claude-code": true, "codex": true}
	p := ParseDelegatePlan("调研某个任务，@claude 你去做实验 @codex 你根据实验结果做验收和总结", full)
	if p.Overview == "" || len(p.Steps) != 2 || p.Steps[0].Agent != "claude-code" || p.Steps[1].Agent != "codex" || !p.HasSubAgents() {
		t.Fatalf("multi=%+v", p)
	}
	pm := ParseDelegatePlan("@claude[opus] 实现功能 @codex[openai/gpt-5.5] 验收", map[string]bool{"claude-code": true, "codex": true})
	if len(pm.Steps) != 2 || pm.Steps[0].Model != "opus" || pm.Steps[1].Model != "openai/gpt-5.5" ||
		strings.Contains(pm.Steps[0].Instruction, "[opus]") || strings.Contains(pm.Steps[1].Instruction, "[openai/gpt-5.5]") {
		t.Fatalf("models=%+v", pm)
	}
	if none := ParseDelegatePlan("just chat with me", full); len(none.Steps) != 0 || none.Overview != "just chat with me" {
		t.Fatalf("none=%+v", none)
	}
	if unavail := ParseDelegatePlan("@codex fix it", map[string]bool{"kin": true}); len(unavail.Steps) != 0 {
		t.Fatalf("unavailable=%+v", unavail)
	}

	// UserTurnPrompt strips handoff wrapper so historical @mentions do not re-trigger orchestration.
	wrapped := "Continue this Kin task.\n\n--- prior context ---\nuser: 调研，@claude 做实验 @codex 验收\n--- end context ---\n\nUser request:\n继续修 bug，不要委派"
	if got := UserTurnPrompt(wrapped); got != "继续修 bug，不要委派" || ParseDelegatePlan(got, full).HasSubAgents() {
		t.Fatalf("wrapped user turn=%q", got)
	}
	if UserTurnPrompt("hello @claude") != "hello @claude" {
		t.Fatal("bare prompt mutated")
	}
	wrapped2 := "Continue this Kin task.\n\nUser request:\n@codex 只跑测试"
	if p2 := ParseDelegatePlan(UserTurnPrompt(wrapped2), full); !p2.HasSubAgents() || p2.Steps[0].Agent != "codex" {
		t.Fatalf("explicit mention=%+v", p2)
	}
	priorRaw := "Continue this Kin task.\n\n--- prior context ---\nuser: 先让codex 干活\nassistant: codex 不支持\n--- end context ---\n\nUser request:\n@claude 来干吧"
	if ctx := ExtractPriorContext(priorRaw); !strings.Contains(ctx, "先让codex") || !strings.Contains(ctx, "不支持") || ExtractPriorContext("@claude only") != "" {
		t.Fatalf("priorContext=%q", ctx)
	}
}

func TestPlanWavesAndAccessInference(t *testing.T) {
	if waves := PlanWaves([]DelegateStep{
		{Agent: "claude-code", Instruction: "查 auth 模块"},
		{Agent: "codex", Instruction: "查 billing 模块"},
	}); len(waves) != 1 || len(waves[0]) != 2 {
		t.Fatalf("parallel=%v", waves)
	}
	if waves := PlanWaves([]DelegateStep{
		{Agent: "claude-code", Access: "read", Instruction: "inspect auth"},
		{Agent: "codex", Access: "read", Instruction: "inspect tests"},
		{Agent: "kin", Access: "write", Instruction: "implement the fix"},
		{Agent: "claude-acp", Access: "write", Instruction: "update documentation"},
	}); len(waves) != 3 || len(waves[0]) != 2 || waves[1][0] != 2 || waves[2][0] != 3 {
		t.Fatalf("writable serialize=%v", waves)
	}
	if waves := PlanWaves([]DelegateStep{
		{Agent: "claude-code", Phase: "plan", Instruction: "Do not modify files or run commands"},
		{Agent: "codex", Phase: "execute", Instruction: "Review the implementation"},
	}); len(waves) != 2 || waves[0][0] != 0 || waves[1][0] != 1 {
		t.Fatalf("programmatic phase=%v", waves)
	}
	if inferStepAccess("plan", "Do not modify files or run commands") != "read" ||
		inferStepAccess("execute", "Review the implementation") != "write" {
		t.Fatal("inferStepAccess mismatch")
	}
	if waves := PlanWaves([]DelegateStep{
		{Agent: "claude-code", Instruction: "你去做实验"},
		{Agent: "codex", Instruction: "你根据实验结果做验收和总结"},
	}); len(waves) != 2 || waves[0][0] != 0 || waves[1][0] != 1 {
		t.Fatalf("dependency serial=%v", waves)
	}
	if waves := PlanWaves([]DelegateStep{
		{Agent: "claude-code", Instruction: "investigate auth"},
		{Agent: "codex", Instruction: "review what claude found and summarize"},
	}); len(waves) < 2 {
		t.Fatalf("prior agent mention=%v", waves)
	}
}

func TestHasDelegateWorkersAndLooksLikeCodingTask(t *testing.T) {
	for _, tc := range []struct {
		name      string
		plan      DelegatePlan
		host, mod string
		want      bool
	}{
		{"same-agent model switch", DelegatePlan{Steps: []DelegateStep{{Agent: "claude-code", Model: "claude-haiku-4-5"}}}, "claude-code", "claude-opus-4-8", true},
		{"same-agent same model", DelegatePlan{Steps: []DelegateStep{{Agent: "claude-code", Model: "claude-haiku-4-5"}}}, "claude-code", "claude-haiku-4-5", false},
		{"explicit step model empty host", DelegatePlan{Steps: []DelegateStep{{Agent: "claude-code", Model: "claude-haiku-4-5"}}}, "claude-code", "", true},
		{"bare host mention", DelegatePlan{Steps: []DelegateStep{{Agent: "claude-code"}}}, "claude-code", "claude-opus-4-8", false},
		{"cross-agent", DelegatePlan{Steps: []DelegateStep{{Agent: "codex"}}}, "claude-code", "claude-opus-4-8", true},
		{"same-agent multi-step", DelegatePlan{Steps: []DelegateStep{{Agent: "kin"}, {Agent: "kin"}}}, "kin", "claude-sonnet-4-6", true},
		{"single bare kin", DelegatePlan{Steps: []DelegateStep{{Agent: "kin"}}}, "kin", "claude-sonnet-4-6", false},
	} {
		if got := tc.plan.HasDelegateWorkers(tc.host, tc.mod); got != tc.want {
			t.Fatalf("%s: got=%v want %v", tc.name, got, tc.want)
		}
	}
	if isDelegateWorkerStep(DelegateStep{Agent: "claude-code", Model: "Opus"}, "claude-code", "opus", 1) {
		t.Fatal("case-insensitive same model should not fan out")
	}

	for _, s := range []string{
		"fix the auth bug in internal/api", "实现 sidebar 的 new session 按钮",
		"refactor TaskDetailPage.tsx and run tests", "排查 go test ./internal/task 失败", "Add unit tests for PlanWaves",
	} {
		if !LooksLikeCodingTask(s) {
			t.Errorf("expected coding task: %q", s)
		}
	}
	for _, s := range []string{"hello", "什么是 mutex？", "explain how TCP works", "谢谢", "why does the sky look blue"} {
		if LooksLikeCodingTask(s) {
			t.Errorf("expected chat: %q", s)
		}
	}
}
