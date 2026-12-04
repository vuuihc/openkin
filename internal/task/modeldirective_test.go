package task

import (
	"context"
	"testing"
)

func TestExtractModelDirective(t *testing.T) {
	ctx := context.Background()
	c := &stubProviderClient{content: `{"per_agent":{"codex":"gpt-5"}}`}
	if _, ok := ExtractModelDirective(ctx, c, "m", "帮我修一下登录的 bug"); ok || c.calls.Load() != 0 {
		t.Fatalf("plain prompt called=%d", c.calls.Load())
	}
	if _, ok := ExtractModelDirective(ctx, nil, "m", "用 gpt-5 执行"); ok {
		t.Fatal("nil client should yield ok=false")
	}

	c2 := &stubProviderClient{content: `{"global":"","per_agent":{"codex":"GPT 5.6 Terra"},"planner_tier":"","executor_tier":""}`}
	if d, ok := ExtractModelDirective(ctx, c2, "m", "这个任务用 Codex 的 GPT 5.6 Terra 去执行"); !ok || d.PerAgent["codex"] != "GPT 5.6 Terra" || c2.calls.Load() != 1 {
		t.Fatalf("d=%+v ok=%v calls=%d", d, ok, c2.calls.Load())
	}
}

func TestModelDirectiveApplyAndRoleSplit(t *testing.T) {
	cat := BuiltinCatalog()
	plan := &DelegatePlan{Steps: []DelegateStep{
		{Agent: "claude-code", Instruction: "做实验", Model: "explicit-model"},
		{Agent: "codex", Instruction: "根据实验结果验收"},
		{Agent: "codex-acp", Instruction: "跑一下测试"},
	}}
	ModelDirective{Global: "gpt-5.1-codex", PerAgent: map[string]string{"codex": "gpt 5.1 codex max"}}.ApplyTo(plan, cat)
	if plan.Steps[0].Model != "explicit-model" || plan.Steps[1].Model != "gpt-5.1-codex-max" || plan.Steps[2].Model != "gpt-5.1-codex" {
		t.Fatalf("precedence=%+v", plan.Steps)
	}

	tierPlan := &DelegatePlan{Steps: []DelegateStep{
		{Agent: "claude-code", Instruction: "先做架构设计与调研方案"},
		{Agent: "codex", Instruction: "根据方案实现并修复问题"},
	}}
	ModelDirective{PlannerTier: TierSmart, ExecutorTier: TierFast}.ApplyTo(tierPlan, cat)
	if tierPlan.Steps[0].Model != "claude-opus-4-8" || tierPlan.Steps[1].Model != "o4-mini" {
		t.Fatalf("tiers=%+v", tierPlan.Steps)
	}

	d := ModelDirective{Global: "opus", PerAgent: map[string]string{"codex": "mini"}}
	if d.ForAgent("codex", cat) != "o4-mini" || d.ForAgent("claude-code", cat) != "claude-opus-4-8" ||
		(ModelDirective{PlannerTier: TierSmart}).ForAgent("codex", cat) != "" {
		t.Fatal("ForAgent mismatch")
	}

	if (ModelDirective{PlannerTier: TierSmart}).WantsRoleSplit() ||
		!(ModelDirective{PlannerTier: TierSmart, ExecutorTier: TierFast}).WantsRoleSplit() ||
		(ModelDirective{PlannerTier: TierFast, ExecutorTier: TierFast}).WantsRoleSplit() {
		t.Fatal("WantsRoleSplit mismatch")
	}
	split, ok := (ModelDirective{PlannerTier: TierSmart, ExecutorTier: TierFast}).BuildRoleSplitPlan("claude-code", "修登录 bug", cat)
	if !ok || len(split.Steps) != 2 || split.Steps[0].Model != "claude-opus-4-8" || split.Steps[1].Model != "claude-haiku-4-5" ||
		split.Steps[0].Agent != "claude-code" || split.Steps[1].Agent != "claude-code" {
		t.Fatalf("split=%+v ok=%v", split, ok)
	}
}

func TestBuiltinCatalogAndNormalizeOrRaw(t *testing.T) {
	c := BuiltinCatalog()
	for _, tc := range []struct {
		agent, in, want string
		ok              bool
	}{
		{"claude-code", "opus", "claude-opus-4-8", true},
		{"claude-code", "Opus 4.8", "claude-opus-4-8", true},
		{"claude-code", "haiku", "claude-haiku-4-5", true},
		{"codex", "gpt 5.1 codex max", "gpt-5.1-codex-max", true},
		{"codex", "mini", "o4-mini", true},
		{"codex", "gpt-5.1-codex", "gpt-5.1-codex", true},
		{"codex", "gpt-5.6-terra", "", false},
		{"claude-code", "", "", false},
	} {
		if got, ok := c.Normalize(tc.agent, tc.in); ok != tc.ok || got != tc.want {
			t.Errorf("Normalize(%q,%q)=(%q,%v) want (%q,%v)", tc.agent, tc.in, got, ok, tc.want, tc.ok)
		}
	}

	for _, tc := range []struct {
		agent string
		tier  ModelTier
		want  string
		ok    bool
	}{
		{"claude-code", TierSmart, "claude-opus-4-8", true},
		{"claude-code", TierFast, "claude-haiku-4-5", true},
		{"codex", TierSmart, "gpt-5.1-codex-max", true},
		{"codex", TierFast, "o4-mini", true},
		{"claude-code", TierBalanced, "claude-sonnet-4-6", true},
		{"nope", TierSmart, "", false},
	} {
		if got, ok := c.PickByTier(tc.agent, tc.tier); ok != tc.ok || got != tc.want {
			t.Errorf("PickByTier(%q,%q)=(%q,%v) want (%q,%v)", tc.agent, tc.tier, got, ok, tc.want, tc.ok)
		}
	}

	for in, want := range map[string]ModelTier{
		"聪明": TierSmart, "贵": TierSmart, "smart": TierSmart,
		"便宜": TierFast, "cheap": TierFast, "快": TierFast,
		"balanced": TierBalanced, "均衡": TierBalanced, "": "", "weird": "",
	} {
		if got := NormalizeTier(in); got != want {
			t.Errorf("NormalizeTier(%q)=%q want %q", in, got, want)
		}
	}

	if c.TierOf("claude-code", "opus") != TierSmart || c.TierOf("claude-code", "haiku") != TierFast || c.TierOf("kin", "opus") != "" {
		t.Fatal("TierOf mismatch")
	}
	if normalizeOrRaw(c, "kin", "opus") != "" || normalizeOrRaw(c, "claude-code", "opus") != "claude-opus-4-8" ||
		normalizeOrRaw(c, "kin", "provider/my-model") != "provider/my-model" || normalizeOrRaw(c, "codex", "gpt-5.5") != "gpt-5.5" {
		t.Fatal("normalizeOrRaw mismatch")
	}
}
