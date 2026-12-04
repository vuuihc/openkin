package task

import (
	"context"
	"strings"
	"testing"
)

func TestTitleHelpers(t *testing.T) {
	if TruncateTitle("  hello world  ", 80) != "hello world" ||
		TruncateTitle("line1\nline2", 80) != "line1" ||
		TruncateTitle("", 10) != "New chat" {
		t.Fatal("TruncateTitle mismatch")
	}
	got := TruncateTitle(strings.Repeat("你好", 40), 48)
	if !strings.HasSuffix(got, "…") || len([]rune(strings.TrimSuffix(got, "…"))) > 48 {
		t.Fatalf("rune truncation=%q", got)
	}

	for _, tc := range []struct{ in, want string }{
		{`"Fix auth tests"`, "Fix auth tests"},
		{"**修复登录测试**\nextra", "修复登录测试"},
		{"Summarize the repo.", "Summarize the repo"},
		{"  'hello'  ", "hello"},
	} {
		if got := cleanGeneratedTitle(tc.in); got != tc.want {
			t.Fatalf("clean(%q)=%q want %q", tc.in, got, tc.want)
		}
	}

	ctx := context.Background()
	if got, err := SummarizeTitle(ctx, &stubProviderClient{content: `"Fix flaky auth test"`}, "m", "please fix"); err != nil || got != "Fix flaky auth test" {
		t.Fatalf("SummarizeTitle=(%q,%v)", got, err)
	}
	if _, err := SummarizeTitle(ctx, &stubProviderClient{content: "   "}, "m", "x"); err == nil {
		t.Fatal("expected empty title error")
	}
	if _, err := SummarizeTitle(ctx, nil, "m", "x"); err == nil {
		t.Fatal("expected nil client error")
	}
}
