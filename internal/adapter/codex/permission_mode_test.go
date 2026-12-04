package codex

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/adapter"
)

func TestPermissionModeAndReadOnlyFlags(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake agent")
	}
	dir := t.TempDir()
	logPath := filepath.Join(dir, "args.log")
	bin := filepath.Join(dir, "fake-codex")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" > " + logPath + "\ncat <<'EOF'\n" +
		`{"type":"thread.started","thread_id":"th1"}` + "\n" +
		`{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}` + "\nEOF\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name, mode string
		access     adapter.WorkspaceAccess
		want, deny []string
	}{
		{"yolo", adapter.PermissionYOLO, "", []string{"--dangerously-bypass-approvals-and-sandbox"}, nil},
		{"accept_edits", adapter.PermissionAcceptEdits, "", []string{"--sandbox", "workspace-write"}, nil},
		{"default", adapter.PermissionDefault, "", nil, []string{"--dangerously-bypass", "--sandbox"}},
		{"readonly ignores yolo", adapter.PermissionYOLO, adapter.AccessSourceReadOnly, []string{"--sandbox", "read-only", "features.hooks=false"}, []string{"--dangerously-bypass", "workspace-write"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_ = os.Remove(logPath)
			h, err := (&Adapter{Binary: bin}).Start(context.Background(), adapter.TaskSpec{
				ID: "t1", Agent: "codex", Cwd: dir, Prompt: "hi",
				PermissionMode: tc.mode,
				RunMeta:        adapter.RunMetadata{WorkspaceAccess: tc.access},
			})
			if err != nil {
				t.Fatal(err)
			}
			for range h.Events() {
			}
			data, err := os.ReadFile(logPath)
			if err != nil {
				t.Fatal(err)
			}
			args := string(data)
			for _, w := range tc.want {
				if !strings.Contains(args, w) {
					t.Fatalf("missing %q in %s", w, args)
				}
			}
			for _, d := range tc.deny {
				if strings.Contains(args, d) {
					t.Fatalf("unexpected %q in %s", d, args)
				}
			}
		})
	}
}
