package workspace

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/toolpath"
)

// TestGitHelperProcess is re-exec'd as a fake git binary.
func TestGitHelperProcess(t *testing.T) {
	if os.Getenv("KIN_GIT_HELPER") != "1" {
		return
	}
	var gitArgs []string
	for i, a := range os.Args {
		if a == "--" {
			gitArgs = os.Args[i+1:]
			break
		}
	}
	switch os.Getenv("KIN_GIT_HELPER_MODE") {
	case "echo-args":
		fmt.Print(strings.Join(gitArgs, "\n"))
	case "echo-env":
		fmt.Print(os.Getenv(os.Getenv("KIN_GIT_HELPER_ENVKEY")))
	case "stderr-large":
		_, _ = os.Stderr.Write(bytes.Repeat([]byte("E"), 80*1024))
		os.Exit(1)
	case "stdout-large":
		_, _ = os.Stdout.Write(bytes.Repeat([]byte("O"), 70*1024))
	case "sleep":
		time.Sleep(5 * time.Second)
	case "exit-holding-pipe":
		child := exec.Command(os.Args[0], "-test.run=TestGitHelperProcess")
		for _, kv := range os.Environ() {
			if !strings.HasPrefix(kv, "KIN_GIT_HELPER") {
				child.Env = append(child.Env, kv)
			}
		}
		child.Env = append(child.Env, "KIN_GIT_HELPER=1", "KIN_GIT_HELPER_MODE=sleep")
		child.Stdout = os.Stdout
		if err := child.Start(); err != nil {
			os.Exit(3)
		}
		fmt.Print("done")
	default:
		os.Exit(2)
	}
	os.Exit(0)
}

type helperRunner struct {
	mode string
	env  map[string]string
}

func (h helperRunner) Run(ctx context.Context, dir string, env map[string]string, limit int64, args ...string) ([]byte, error) {
	merged := map[string]string{"KIN_GIT_HELPER": "1", "KIN_GIT_HELPER_MODE": h.mode}
	for k, v := range h.env {
		merged[k] = v
	}
	for k, v := range env {
		merged[k] = v
	}
	bin, err := os.Executable()
	if err != nil {
		return nil, err
	}
	return (execGit{Path: bin}).Run(ctx, dir, merged, limit, append([]string{"-test.run=TestGitHelperProcess", "--"}, args...)...)
}

func TestGitRunnerSafetyAndLimits(t *testing.T) {
	ctx := context.Background()

	out, err := (helperRunner{mode: "echo-args"}).Run(ctx, t.TempDir(), nil, ControlStdoutLimit, "status", "--porcelain=v1", "-z", "file; rm -rf /")
	if err != nil || !strings.Contains(string(out), "file; rm -rf /") || strings.Contains(string(out), "rm: ") {
		t.Fatalf("echo-args=%q err=%v", out, err)
	}

	out, err = (helperRunner{mode: "echo-env", env: map[string]string{"KIN_GIT_HELPER_ENVKEY": "GIT_TERMINAL_PROMPT"}}).
		Run(ctx, "", map[string]string{"GIT_TERMINAL_PROMPT": "1"}, ControlStdoutLimit, "rev-parse", "HEAD")
	if err != nil || string(out) != "0" {
		t.Fatalf("GIT_TERMINAL_PROMPT=%q err=%v", out, err)
	}

	shim := filepath.Join(t.TempDir(), toolpath.SessionShimComponent, "abc")
	t.Run("PATH filters wrapper and resolveGit skips wrapper", func(t *testing.T) {
		t.Setenv("PATH", strings.Join([]string{shim, "/usr/bin"}, string(filepath.ListSeparator)))
		out, err := (helperRunner{mode: "echo-env", env: map[string]string{"KIN_GIT_HELPER_ENVKEY": "PATH"}}).
			Run(ctx, "", nil, ControlStdoutLimit, "rev-parse", "HEAD")
		if err != nil || strings.Contains(string(out), toolpath.SessionShimComponent) || !strings.Contains(string(out), "/usr/bin") {
			t.Fatalf("PATH=%q err=%v", out, err)
		}
		_ = os.MkdirAll(shim, 0o755)
		wrapper := filepath.Join(shim, "git")
		_ = os.WriteFile(wrapper, []byte("#!/bin/sh\n"), 0o755)
		t.Setenv("PATH", shim)
		if got := resolveGit(); got != "" && toolpath.Refuse(got) != "" {
			t.Fatalf("resolved wrapper %q", got)
		}
		t.Setenv(gitPathEnv, wrapper)
		if got := resolveGit(); got != "" {
			t.Fatalf("resolved override wrapper %q", got)
		}
	})

	if _, err := (helperRunner{mode: "stderr-large"}).Run(ctx, "", nil, ControlStdoutLimit, "fail"); err == nil || len(err.Error()) > 64*1024+512 || !strings.Contains(err.Error(), "git ") {
		t.Fatalf("stderr-large err=%v", err)
	}
	if _, err := (helperRunner{mode: "stdout-large"}).Run(ctx, "", nil, ControlStdoutLimit, "blob"); !errors.Is(err, ErrOutputTooLarge) {
		t.Fatalf("stdout-large err=%v", err)
	}
	dlCtx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if _, err := (helperRunner{mode: "sleep"}).Run(dlCtx, "", nil, ControlStdoutLimit, "sleep"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("deadline err=%v", err)
	}
	start := time.Now()
	if out, err := (helperRunner{mode: "exit-holding-pipe"}).Run(ctx, "", nil, ControlStdoutLimit, "rev-parse", "HEAD"); err != nil || string(out) != "done" || time.Since(start) > 2*pipeGrace {
		t.Fatalf("pipe-holder out=%q elapsed=%v err=%v", out, time.Since(start), err)
	}

	g := execGit{Path: "git"}
	if _, err := g.Run(ctx, "", nil, ControlStdoutLimit, "status", "foo\x00bar"); err == nil || !strings.Contains(err.Error(), "NUL") {
		t.Fatalf("nul arg err=%v", err)
	}
	if _, err := g.Run(ctx, "", map[string]string{"BAD\x00KEY": "v"}, ControlStdoutLimit, "status"); err == nil {
		t.Fatal("expected NUL env error")
	}

	merged := mergeEnv([]string{"A=1", "B=2", "GIT_TERMINAL_PROMPT=1"}, map[string]string{"GIT_TERMINAL_PROMPT": "0", "C": "3"})
	kvMap := map[string]string{}
	for _, kv := range merged {
		k, v, _ := strings.Cut(kv, "=")
		if _, dup := kvMap[k]; dup {
			t.Fatalf("duplicate key %q", k)
		}
		kvMap[k] = v
	}
	if kvMap["GIT_TERMINAL_PROMPT"] != "0" || kvMap["C"] != "3" || kvMap["A"] != "1" {
		t.Fatalf("merged=%v", kvMap)
	}

	if path, err := exec.LookPath("git"); err == nil {
		nonRepo := t.TempDir()
		_ = os.WriteFile(filepath.Join(nonRepo, "x"), []byte("x"), 0o600)
		if _, err := (execGit{Path: path}).Run(ctx, nonRepo, nil, ControlStdoutLimit, "status"); err == nil {
			t.Fatal("expected non-repo error")
		}
	}
}
