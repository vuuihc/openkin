package github

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/workspace"
)

type publishFixture struct {
	dir, origin, canonical string
	manager                *workspace.Manager
}

func newPublishFixture(t *testing.T) *publishFixture {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	f := &publishFixture{dir: t.TempDir(), origin: t.TempDir(), canonical: "github.com/owner/app"}
	run := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	run(f.origin, "init", "--bare", "--initial-branch=main", ".")
	run(f.dir, "init", "--initial-branch=main", ".")
	run(f.dir, "config", "user.email", "kin@test.local")
	run(f.dir, "config", "user.name", "Kin Test")
	run(f.dir, "config", "gc.auto", "0")
	run(f.dir, "config", "maintenance.auto", "false")
	_ = os.WriteFile(filepath.Join(f.dir, "README"), []byte("hi\n"), 0o644)
	run(f.dir, "add", "README")
	run(f.dir, "commit", "-m", "init")
	run(f.dir, "remote", "add", "origin", "https://github.com/owner/app.git")
	run(f.dir, "config", "url."+f.origin+".pushInsteadOf", "https://github.com/owner/app.git")
	f.manager = workspace.NewManager(t.TempDir())
	if err := f.manager.CreateBranch(context.Background(), f.dir, "kin/task/t1/g1"); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *publishFixture) git(dir string, args ...string) string {
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.CombinedOutput()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func TestPublishSuccessAndPartialFailures(t *testing.T) {
	ctx := context.Background()

	t.Run("pushes branch and creates PR", func(t *testing.T) {
		f := newPublishFixture(t)
		argsFile := filepath.Join(t.TempDir(), "args")
		gh := fakeGH(t, "#!/bin/sh\nprintf '%s\\n' \"$@\" > "+argsFile+"\nprintf 'https://github.com/owner/app/pull/7\\n'\n")
		out, err := publishWith(ctx, f.manager, gh, PublishRequest{Dir: f.dir, Title: "Add the thing", Body: "It does the thing."})
		head := f.git(f.dir, "rev-parse", "HEAD")
		if err != nil || out.Blocked != "" || !out.Pushed ||
			f.git(f.origin, "rev-parse", "refs/heads/kin/task/t1/g1") != head ||
			out.Number != 7 || out.URL != "https://github.com/owner/app/pull/7" ||
			out.Repo.Canonical() != f.canonical || out.Branch != "kin/task/t1/g1" || out.HeadOID != head {
			t.Fatalf("out=%+v err=%v", out, err)
		}
		args, _ := os.ReadFile(argsFile)
		want := "pr create --repo owner/app --head kin/task/t1/g1 --title Add the thing --body It does the thing."
		if strings.Join(strings.Fields(string(args)), " ") != want {
			t.Fatalf("args=%q", string(args))
		}
	})

	t.Run("pushes when forge returns 404 on default probe", func(t *testing.T) {
		f := newPublishFixture(t)
		f.git(f.dir, "checkout", "-q", "-b", "trunk")
		out, err := publishWith(ctx, f.manager, fakeGH(t, "#!/bin/sh\necho 'gh: Not Found (HTTP 404)' >&2\nexit 1\n"), PublishRequest{Dir: f.dir, Title: "t", Body: "b"})
		if err != nil || out.Blocked != "" || f.git(f.origin, "rev-parse", "refs/heads/trunk") == "" {
			t.Fatalf("out=%+v err=%v", out, err)
		}
	})

	t.Run("reports gh error after successful push", func(t *testing.T) {
		f := newPublishFixture(t)
		gh := fakeGH(t, "#!/bin/sh\necho 'a pull request for branch \"kin/task/t1/g1\" into branch \"main\" already exists' >&2\nexit 1\n")
		out, err := publishWith(ctx, f.manager, gh, PublishRequest{Dir: f.dir, Title: "t", Body: "b"})
		if err != nil || !out.Pushed || out.Number != 0 || out.URL != "" || !strings.Contains(out.Reason, "already exists") ||
			f.git(f.origin, "rev-parse", "refs/heads/kin/task/t1/g1") != f.git(f.dir, "rev-parse", "HEAD") {
			t.Fatalf("out=%+v err=%v", out, err)
		}
	})
}

func TestPublishBlockedCases(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name        string
		setup       func(*testing.T, *publishFixture) (gh GHClient, dir string)
		wantBlocked string
		check       func(*testing.T, *publishFixture, PublishOutcome)
	}{
		{
			name: "recorded default branch",
			setup: func(t *testing.T, f *publishFixture) (GHClient, string) {
				head := f.git(f.dir, "rev-parse", "HEAD")
				f.git(f.dir, "update-ref", "refs/remotes/origin/main", head)
				f.git(f.dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
				f.git(f.dir, "checkout", "-q", "main")
				return fakeGH(t, "#!/bin/sh\nexit 0\n"), f.dir
			},
			wantBlocked: PublishBlockedDefault,
			check: func(t *testing.T, f *publishFixture, out PublishOutcome) {
				if out.Pushed || f.git(f.origin, "rev-parse", "refs/heads/main") != "" {
					t.Fatal("pushed main")
				}
			},
		},
		{
			name: "main when default unknown skips forge query",
			setup: func(t *testing.T, f *publishFixture) (GHClient, string) {
				f.git(f.dir, "checkout", "-q", "main")
				argv := filepath.Join(t.TempDir(), "gh-argv")
				return fakeGH(t, "#!/bin/sh\nprintf '%s\\n' \"$@\" >> "+argv+"\nexit 0\n"), f.dir
			},
			wantBlocked: PublishBlockedDefault,
			check: func(t *testing.T, f *publishFixture, out PublishOutcome) {
				if f.git(f.origin, "rev-parse", "refs/heads/main") != "" ||
					strings.Contains(out.Reason, "repository's default branch") || !strings.Contains(out.Reason, "records which branch") {
					t.Fatalf("reason=%q", out.Reason)
				}
			},
		},
		{
			name: "forge named default branch",
			setup: func(t *testing.T, f *publishFixture) (GHClient, string) {
				f.git(f.dir, "branch", "-m", "trunk")
				return fakeGH(t, "#!/bin/sh\nprintf '{\"default_branch\":\"trunk\",\"private\":true}\\n'\n"), f.dir
			},
			wantBlocked: PublishBlockedDefault,
			check: func(t *testing.T, f *publishFixture, out PublishOutcome) {
				if !strings.Contains(out.Reason, "trunk") || !strings.Contains(out.Reason, "repository's default branch") ||
					f.git(f.origin, "rev-parse", "refs/heads/trunk") != "" {
					t.Fatalf("reason=%q", out.Reason)
				}
			},
		},
		{
			name: "dirty takes precedence over default branch",
			setup: func(t *testing.T, f *publishFixture) (GHClient, string) {
				f.git(f.dir, "checkout", "-q", "main")
				_ = os.WriteFile(filepath.Join(f.dir, "notes.md"), []byte("uncommitted\n"), 0o644)
				return fakeGH(t, "#!/bin/sh\nexit 0\n"), f.dir
			},
			wantBlocked: PublishBlockedDirty,
			check: func(t *testing.T, _ *publishFixture, out PublishOutcome) {
				if !strings.Contains(out.Reason, "notes.md") {
					t.Fatalf("reason=%q", out.Reason)
				}
			},
		},
		{
			name: "dirty branch",
			setup: func(t *testing.T, f *publishFixture) (GHClient, string) {
				_ = os.WriteFile(filepath.Join(f.dir, "notes.md"), []byte("uncommitted\n"), 0o644)
				return fakeGH(t, "#!/bin/sh\nexit 0\n"), f.dir
			},
			wantBlocked: PublishBlockedDirty,
			check: func(t *testing.T, f *publishFixture, out PublishOutcome) {
				if out.Pushed || !strings.Contains(out.Reason, "notes.md") || f.git(f.origin, "rev-parse", "refs/heads/kin/task/t1/g1") != "" {
					t.Fatalf("out=%+v", out)
				}
			},
		},
		{
			name: "no github origin",
			setup: func(t *testing.T, f *publishFixture) (GHClient, string) {
				f.git(f.dir, "remote", "set-url", "origin", f.origin)
				return fakeGH(t, "#!/bin/sh\nexit 0\n"), f.dir
			},
			wantBlocked: PublishBlockedNoRemote,
		},
		{
			name: "detached head",
			setup: func(t *testing.T, f *publishFixture) (GHClient, string) {
				f.git(f.dir, "checkout", "-q", "--detach")
				return fakeGH(t, "#!/bin/sh\nexit 0\n"), f.dir
			},
			wantBlocked: PublishBlockedDetached,
		},
		{
			name: "not a checkout",
			setup: func(t *testing.T, _ *publishFixture) (GHClient, string) {
				return fakeGH(t, "#!/bin/sh\nexit 0\n"), t.TempDir()
			},
			wantBlocked: PublishBlockedNotACheckout,
		},
		{
			name: "no gh binary",
			setup: func(t *testing.T, f *publishFixture) (GHClient, string) {
				t.Setenv(ghPathEnv, filepath.Join(t.TempDir(), "no-such-gh"))
				return GHClient{}, f.dir
			},
			wantBlocked: PublishBlockedNoGH,
			check: func(t *testing.T, f *publishFixture, out PublishOutcome) {
				if out.Pushed || f.git(f.origin, "rev-parse", "refs/heads/kin/task/t1/g1") != "" {
					t.Fatal("pushed without gh")
				}
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newPublishFixture(t)
			gh, dir := tc.setup(t, f)
			var runner ghRunner = gh
			if tc.wantBlocked == PublishBlockedNoGH {
				runner = nil
			}
			out, err := publishWith(ctx, f.manager, runner, PublishRequest{Dir: dir, Title: "t", Body: "b"})
			if err != nil || out.Blocked != tc.wantBlocked {
				t.Fatalf("out=%+v err=%v wantBlocked=%q", out, err, tc.wantBlocked)
			}
			if tc.check != nil {
				tc.check(t, f, out)
			}
		})
	}
}

type answeringGH func(context.Context, ...string) ([]byte, error)

func (f answeringGH) Run(ctx context.Context, args ...string) ([]byte, error) { return f(ctx, args...) }

func TestForgeProbeDeadline(t *testing.T) {
	var left time.Duration
	gh := answeringGH(func(ctx context.Context, _ ...string) ([]byte, error) {
		deadline, ok := ctx.Deadline()
		if !ok {
			return nil, errors.New("missing deadline")
		}
		left = time.Until(deadline)
		return []byte(`{"default_branch":"trunk"}`), nil
	})
	if name := forgeDefaultBranch(context.Background(), gh, Repo{Owner: "owner", Name: "app"}); name != "trunk" ||
		left <= 0 || left > forgeProbeTimeout || forgeProbeTimeout > ghTimeout {
		t.Fatalf("name=%q left=%s", name, left)
	}
}
