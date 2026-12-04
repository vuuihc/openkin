package node

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func attachBlock(entries ...[2]string) string {
	var b strings.Builder
	b.WriteString("please compare\n\nAttached files:\n")
	for _, entry := range entries {
		b.WriteString("- " + entry[0] + ": " + entry[1] + "\n")
	}
	return b.String()
}

func TestHubAttachments(t *testing.T) {
	dir := uploadsFor(t, "ab12.png", "cd34.md")
	outside := filepath.Join(t.TempDir(), "ef56.png")
	_ = os.WriteFile(outside, []byte("x"), 0o600)
	nested := filepath.Join(dir, "nested")
	_ = os.MkdirAll(nested, 0o700)
	inner := filepath.Join(nested, "gh78.png")
	_ = os.WriteFile(inner, []byte("x"), 0o600)
	_ = os.MkdirAll(filepath.Join(dir, "d1r.png"), 0o700)

	prompt := attachBlock(
		[2]string{"shot.png", filepath.Join(dir, "ab12.png")},
		[2]string{"notes.md", filepath.Join(dir, "cd34.md")},
		[2]string{"elsewhere.png", outside},
		[2]string{"inner.png", inner},
		[2]string{"gone.png", filepath.Join(dir, "gone.png")},
		[2]string{"dir.png", filepath.Join(dir, "d1r.png")},
		[2]string{"typed.png", "/home/someone/Pictures/shot.png"},
	)
	got := hubAttachments(prompt, dir)
	if len(got) != 2 || got[0] != (worker.Attachment{Path: filepath.Join(dir, "ab12.png"), Stored: "ab12.png"}) || got[1].Stored != "cd34.md" {
		t.Fatalf("attachments = %#v", got)
	}

	// Raw prompt path preserved verbatim.
	raw := dir + "/./ab12.png"
	if g := hubAttachments(attachBlock([2]string{"shot.png", raw}), dir); len(g) != 1 || g[0].Path != raw {
		t.Fatalf("raw path = %#v", g)
	}

	// Empty uploads dir or prompt with no attachments yields nothing.
	if len(hubAttachments(attachBlock([2]string{"shot.png", "/state/uploads/ab12.png"}), "")) != 0 ||
		len(hubAttachments("no attachments here", "/state/uploads")) != 0 {
		t.Fatal("expected empty attachments")
	}

	// Respects worker.MaxAttachments cap and produces valid Dispatch.
	names := make([]string, worker.MaxAttachments+3)
	for i := range names {
		names[i] = "aaaa" + string(rune('a'+i)) + ".png"
	}
	cappedDir := uploadsFor(t, names...)
	entries := make([][2]string, len(names))
	for i, name := range names {
		entries[i] = [2]string{name, filepath.Join(cappedDir, name)}
	}
	fullPrompt := attachBlock(entries...)
	capped := hubAttachments(fullPrompt, cappedDir)
	if len(capped) != worker.MaxAttachments {
		t.Fatalf("len = %d, want %d", len(capped), worker.MaxAttachments)
	}
	if err := (&worker.Dispatch{TurnID: "t", TaskID: "task-1", Agent: "a", Prompt: fullPrompt, Attachments: capped}).Validate(); err != nil {
		t.Fatalf("dispatch validate = %v", err)
	}
}
