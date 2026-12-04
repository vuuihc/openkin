package github

import (
	"bytes"
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/toolpath"
	"github.com/vuuihc/openkin/internal/workspace"
)

func TestGHResolveEnvAndClassify(t *testing.T) {
	t.Setenv(ghPathEnv, "/tmp/gh-session-bin/deadbeef/gh")
	if _, err := ResolveGH(); !errors.Is(err, ErrGHUnavailable) || !errors.Is(err, toolpath.ErrUnavailable) {
		t.Fatalf("ResolveGH wrapper err=%v", err)
	}

	t.Setenv("PATH", "/tmp/gh-session-bin/abc")
	var path string
	for _, entry := range ghEnv() {
		if k, v, ok := strings.Cut(entry, "="); ok && k == "PATH" {
			path = v
		}
	}
	if path == "" || strings.Contains(path, toolpath.SessionShimComponent) {
		t.Fatalf("ghEnv PATH=%q", path)
	}

	for _, tc := range []struct {
		stderr string
		want   error
	}{
		{"gh: Bad credentials (HTTP 401)", ErrNotAuthenticated},
		{"gh: API rate limit exceeded (HTTP 403)", ErrRateLimited},
		{"gh: Not Found (HTTP 404)", ErrNotFound},
		{"To get started with GitHub CLI, please run: gh auth login", ErrNotAuthenticated},
		{"gh: something new happened", nil},
	} {
		err := classifyGHError(tc.stderr)
		if tc.want == nil {
			if errors.Is(err, ErrNotAuthenticated) || errors.Is(err, ErrRateLimited) || errors.Is(err, ErrNotFound) {
				t.Fatalf("%q classified unexpectedly: %v", tc.stderr, err)
			}
		} else if !errors.Is(err, tc.want) {
			t.Fatalf("%q: err=%v want %v", tc.stderr, err, tc.want)
		}
	}

	if repo, ok, err := RepoForDir(context.Background(), workspace.NewAnchorResolver(), filepath.Join(t.TempDir(), "gone")); err != nil || ok {
		t.Fatalf("missing dir=%+v ok=%v err=%v", repo, ok, err)
	}
}

func TestGHRunAndLimitWriter(t *testing.T) {
	var buf bytes.Buffer
	w := &limitWriter{w: &buf, n: 16}
	n, err := w.Write(bytes.Repeat([]byte("a"), 40))
	if err != nil || n != 40 || buf.Len() != 16 {
		t.Fatalf("crossing write=(%d,%v) len=%d", n, err, buf.Len())
	}
	if _, err := w.Write([]byte("more")); err != nil || buf.Len() != 16 {
		t.Fatalf("overflow len=%d err=%v", buf.Len(), err)
	}

	noisy := fakeGH(t, "#!/bin/sh\ni=0\nwhile [ $i -lt 400 ]; do echo 'warn' >&2; i=$((i+1)); done\nprintf '{\"number\":42}'\n")
	if out, err := noisy.Run(context.Background(), "api", "/repos/o/r/pulls"); err != nil || string(out) != `{"number":42}` {
		t.Fatalf("noisy out=%q err=%v", out, err)
	}

	linger := fakeGH(t, "#!/bin/sh\n(sleep 30) &\nprintf 'done'\nexit 0\n")
	start := time.Now()
	if out, err := linger.Run(context.Background(), "api", "/repos/o/r/pulls"); err != nil || string(out) != "done" || time.Since(start) > 2*ghPipeGrace {
		t.Fatalf("linger out=%q elapsed=%v err=%v", out, time.Since(start), err)
	}
}
