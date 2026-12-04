package store

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestParseOnePagerSummaryAndContinuePrompt(t *testing.T) {
	md := `# Demo

## North Star
Ship a coaching loop users love.

## Current Focus
Clarify project focus and next steps.

## 工作方式
先跑 make test
不要手改 generated/

- 先读 docs/README.md

## 下一步（你写的）
1. Build one-pager API
2. Wire Task UI
3. Show focus on Project Home
4. Extra should be ignored
`
	sum := ParseOnePagerSummary(md, "Demo", ProjectModeShip)
	if sum.Empty || sum.NorthStar == "" || sum.Focus == "" || len(sum.Next) != 3 {
		t.Fatalf("summary = %+v", sum)
	}
	if def := DefaultOnePagerMarkdown("X", ProjectModeShip); !ParseOnePagerSummary(def, "X", ProjectModeShip).Empty ||
		!strings.Contains(def, "## 工作方式\n\n## ") || strings.Contains(BuildContinuePrompt("X", ProjectModeShip, def, "go"), "How to work here:") {
		t.Fatalf("default template unexpected: %q", def)
	}

	p := BuildContinuePrompt("Demo", ProjectModeShip, md, "do the thing")
	wantWork := "How to work here:\n先跑 make test\n不要手改 generated/\n\n- 先读 docs/README.md"
	if !strings.Contains(p, "Project: Demo") || !strings.Contains(p, "Mode: ship") ||
		!strings.Contains(p, "Mode focus:") || !strings.Contains(p, wantWork) {
		t.Fatalf("prompt = %q", p)
	}
	focus, work, next := strings.Index(p, "Current Focus:"), strings.Index(p, "How to work here:"), strings.Index(p, "\nNext:\n")
	if focus < 0 || work < 0 || next < 0 || !(focus < work && work < next) {
		t.Fatalf("section order focus=%d work=%d next=%d", focus, work, next)
	}
	if _, user, ok := strings.Cut(p, "\n---\n"); !ok || strings.TrimSpace(user) != "do the thing" {
		t.Fatalf("user prompt after separator = %q", p)
	}

	for _, heading := range []string{"How to work here", "Instructions"} {
		if p := BuildContinuePrompt("Demo", ProjectModeShip, "# Demo\n\n## "+heading+"\nrun the tests\n", "go"); !strings.Contains(p, "How to work here:\nrun the tests") {
			t.Fatalf("alias %q failed: %q", heading, p)
		}
	}
	for _, emptyDoc := range []string{
		"# Demo\n\n## 工作方式\n\n## 下一步（你写的）\n1. a\n",
		"# Demo\n\n## 工作方式\n-\n",
		"# Demo\n\n## 工作方式\n—\n",
		"# Demo\n\n## Current Focus\nship\n",
		"# Demo\n\n## 工作方式\n \n\t\n",
	} {
		if p := BuildContinuePrompt("Demo", ProjectModeShip, emptyDoc, "go"); strings.Contains(p, "How to work here:") {
			t.Fatalf("unexpected work instructions in %q", p)
		}
	}

	longDoc := "# Demo\n\n## 工作方式\n" + strings.Repeat("工", 500) + "\n"
	longP := BuildContinuePrompt("Demo", ProjectModeShip, longDoc, "go")
	if !strings.Contains(longP, "How to work here:\n"+strings.Repeat("工", 400)+"…") || strings.Contains(longP, strings.Repeat("工", 401)) {
		t.Fatalf("truncation failed: %q", longP)
	}
	if ctx, _, _ := strings.Cut(longP, "\n---\n"); utf8.RuneCountInString(ctx) > OnePagerDigestMaxRunes {
		t.Fatalf("context runes = %d > %d", utf8.RuneCountInString(ctx), OnePagerDigestMaxRunes)
	}
}
