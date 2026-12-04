package claudecode

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/adapter"
)

func runWithFakeClaudeArgs(t *testing.T, ad *Adapter, spec adapter.TaskSpec) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake agent")
	}
	dir := t.TempDir()
	logPath := filepath.Join(dir, "args.log")
	bin := filepath.Join(dir, "fake-claude")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" > " + logPath + "\ncat <<'EOF'\n" +
		`{"type":"system","subtype":"init","session_id":"s1"}` + "\n" +
		`{"type":"result","subtype":"success","is_error":false,"session_id":"s1","total_cost_usd":0.0,"usage":{"input_tokens":1,"output_tokens":1}}` + "\nEOF\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	ad.Binary = bin
	spec.ID, spec.Agent, spec.Cwd, spec.Prompt = "t1", "claude-code", dir, "hi"
	h, err := ad.Start(context.Background(), spec)
	if err != nil {
		t.Fatal(err)
	}
	for range h.Events() {
	}
	data, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestPermissionModeAndReadOnlyFlags(t *testing.T) {
	for _, tc := range []struct {
		mode string
		want []string
		deny []string
	}{
		{adapter.PermissionYOLO, []string{"--dangerously-skip-permissions", "--permission-mode", "bypassPermissions"}, []string{"--mcp-config", "mcp__kin__approve"}},
		{adapter.PermissionAcceptEdits, []string{"--permission-mode", "acceptEdits"}, []string{"--dangerously-skip-permissions"}},
		{adapter.PermissionDefault, nil, []string{"--dangerously-skip-permissions", "bypassPermissions", "acceptEdits"}},
	} {
		t.Run("writable/"+tc.mode, func(t *testing.T) {
			args := runWithFakeClaudeArgs(t, &Adapter{}, adapter.TaskSpec{PermissionMode: tc.mode})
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

	for _, tc := range []struct {
		mode       string
		wantBridge bool
	}{
		{adapter.PermissionYOLO, false},
		{adapter.PermissionDefault, true},
		{adapter.PermissionAcceptEdits, true},
	} {
		t.Run("readonly/"+tc.mode, func(t *testing.T) {
			args := runWithFakeClaudeArgs(t, &Adapter{KinBinary: "/tmp/kin", DaemonURL: "http://127.0.0.1:1", Token: "token"}, adapter.TaskSpec{
				PermissionMode: tc.mode,
				RunMeta:        adapter.RunMetadata{WorkspaceAccess: adapter.AccessSourceReadOnly},
			})
			for _, w := range []string{"--permission-mode plan", "Read,Glob,Grep,mcp__kin__request_workspace,mcp__kin__ask_user_question", "Bash,Edit,Write,NotebookEdit,Agent", "--mcp-config"} {
				if !strings.Contains(args, w) {
					t.Fatalf("missing %q in %s", w, args)
				}
			}
			for _, d := range []string{"--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "bypassPermissions"} {
				if strings.Contains(args, d) {
					t.Fatalf("unexpected %q in %s", d, args)
				}
			}
			if strings.Contains(args, "--permission-prompt-tool") != tc.wantBridge || (tc.wantBridge && !strings.Contains(args, "mcp__kin__approve")) {
				t.Fatalf("bridge mismatch for %s: %s", tc.mode, args)
			}
		})
	}
}

func TestMCPConfigKeepsWorkerAttributionAndWorkspaceOwnerSeparate(t *testing.T) {
	path, err := writeMCPConfig("/tmp/kin", "task-1", "http://127.0.0.1:7777", "token", adapter.ExecutionRef{ID: "worker-exec", Agent: "claude-code", Step: 2}, "turn-owner")
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(path)
	var cfg struct {
		MCPServers map[string]struct {
			Env map[string]string `json:"env"`
		} `json:"mcpServers"`
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	env := cfg.MCPServers["kin"].Env
	if env["KIN_EXECUTION_ID"] != "worker-exec" || env["KIN_WORKSPACE_EXECUTION_ID"] != "turn-owner" {
		t.Fatalf("env=%v", env)
	}
}
