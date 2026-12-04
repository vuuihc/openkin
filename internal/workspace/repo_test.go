package workspace

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type recordedGit struct {
	calls []struct {
		dir  string
		args []string
	}
	answer func(args []string) ([]byte, error)
}

func (r *recordedGit) Run(_ context.Context, dir string, _ map[string]string, _ int64, args ...string) ([]byte, error) {
	r.calls = append(r.calls, struct {
		dir  string
		args []string
	}{dir, append([]string(nil), args...)})
	if r.answer == nil {
		return nil, nil
	}
	return r.answer(args)
}

func TestResolveRepoAndPaths(t *testing.T) {
	for _, tc := range []struct{ raw, canonical, cloneURL string }{
		{"owner/repo", "github.com/owner/repo", "https://github.com/owner/repo.git"},
		{"owner/repo.git", "github.com/owner/repo", "https://github.com/owner/repo.git"},
		{"https://github.com/owner/repo.git", "github.com/owner/repo", "https://github.com/owner/repo.git"},
		{"git@github.com:owner/repo.git", "github.com/owner/repo", "git@github.com:owner/repo.git"},
		{"ssh://git@github.com/owner/repo.git", "github.com/owner/repo", "ssh://git@github.com/owner/repo.git"},
		{"https://git.example.com/team/repo.git", "git.example.com/team/repo", "https://git.example.com/team/repo.git"},
		{"git@git.example.com:/srv/git/repo.git", "git.example.com/srv/git/repo", "git@git.example.com:/srv/git/repo.git"},
		{"https://ghp_secretvalue@github.com/owner/repo.git", "github.com/owner/repo", "https://github.com/owner/repo.git"},
		{"https://someone:ghp_secretvalue@github.com/owner/repo.git", "github.com/owner/repo", "https://github.com/owner/repo.git"},
		{"https://ghp_secretvalue@git.example.com:8443/team/repo.git", "git.example.com:8443/team/repo", "https://git.example.com:8443/team/repo.git"},
		{"ssh://git:hunter2@github.com/owner/repo.git", "github.com/owner/repo", "ssh://git@github.com/owner/repo.git"},
		{"https://me:sec@ret@github.com/owner/repo.git", "github.com/owner/repo", "https://github.com/owner/repo.git"},
		{"ssh://git:sec@ret@github.com/owner/repo.git", "github.com/owner/repo", "ssh://git@github.com/owner/repo.git"},
	} {
		got, err := ResolveRepo(tc.raw)
		if err != nil || got.Canonical != tc.canonical || got.CloneURL != tc.cloneURL ||
			strings.Contains(got.CloneURL, "ghp_secretvalue") || strings.Contains(got.CloneURL, "hunter2") || strings.Contains(got.CloneURL, "sec@ret") {
			t.Fatalf("ResolveRepo(%q)=%+v err=%v", tc.raw, got, err)
		}
	}

	for _, bad := range []string{
		"ext::sh -c whoami", "ext::git@example.com", "file:///etc", "/srv/git/repo.git", "repo",
		"group/sub/repo", "   ", "--upload-pack=/bin/sh", "owner/repo\n--upload-pack=/bin/sh",
		"https://github.com", "../x@y/z:w", "x@y/z:w", "dir/sub@host:path", "C:/x@y/z",
	} {
		if _, err := ResolveRepo(bad); err == nil {
			t.Errorf("ResolveRepo(%q) unexpectedly succeeded", bad)
		}
	}

	c := NewCheckouts(filepath.Join(t.TempDir(), "checkouts"))
	if p, err := c.pathFor("github.com/owner/repo"); err != nil || p != filepath.Join(c.Root(), "github.com", "owner", "repo") {
		t.Fatalf("pathFor=%q err=%v", p, err)
	}
	for _, bad := range []string{"github.com/../../etc/passwd", "../outside", "..", ".", "github.com/./repo", "github.com//repo", "/etc/passwd"} {
		if p, err := c.pathFor(bad); err == nil || p != "" {
			t.Errorf("pathFor(%q)=(%q,%v)", bad, p, err)
		}
	}

	branches, def := parseLsRemote("ref: refs/heads/main\tHEAD\n7aa\tHEAD\n7aa\trefs/heads/main\n111\trefs/heads/alpha\n222\trefs/heads/zeta\n333\trefs/tags/v1\n")
	if def != "main" || strings.Join(branches, ",") != "alpha,main,zeta" {
		t.Fatalf("parseLsRemote=%v %q", branches, def)
	}
	branches, def = parseLsRemote("444\trefs/heads/only\n")
	if def != "" || len(branches) != 1 || branches[0] != "only" {
		t.Fatalf("parseLsRemote only=%v %q", branches, def)
	}
}

func TestCheckoutsWithRecordedGit(t *testing.T) {
	ctx := context.Background()
	root := filepath.Join(t.TempDir(), "checkouts")

	c := NewCheckouts(root)
	git := &recordedGit{answer: func(args []string) ([]byte, error) {
		switch args[0] {
		case "ls-remote":
			return []byte("ref: refs/heads/main\tHEAD\nabc\trefs/heads/main\n"), nil
		case "clone":
			staging := args[len(args)-1]
			writeTestFile(t, staging, "README.md", "hello\n")
		case "rev-parse":
			return []byte("main\n"), nil
		}
		return nil, nil
	}}
	c.git = git

	rb, err := c.RemoteBranches(ctx, "http://127.0.0.1:7779/origin.git")
	if err != nil {
		t.Fatal(err)
	}
	if back, err := ResolveRepo(rb.CloneURL); err != nil || back.Canonical != rb.Repo {
		t.Fatalf("roundtrip=%+v back=%+v err=%v", rb, back, err)
	}

	git.calls = nil
	rb, err = c.RemoteBranches(ctx, "owner/repo")
	if err != nil || rb.Repo != "github.com/owner/repo" || rb.CloneURL != "https://github.com/owner/repo.git" || rb.DefaultBranch != "main" ||
		len(git.calls) != 1 || git.calls[0].dir != root || strings.Join(git.calls[0].args, " ") != "ls-remote --symref -- https://github.com/owner/repo.git" {
		t.Fatalf("rb=%+v calls=%+v err=%v", rb, git.calls, err)
	}
	git.answer = func([]string) ([]byte, error) { return nil, nil }
	if _, err := c.RemoteBranches(ctx, "owner/repo"); err == nil {
		t.Fatal("accepted remote with no branches")
	}

	for _, bad := range []string{"", "ext::sh -c whoami", "../x@y/z:w", "/srv/git/repo.git", "file:///etc", "../repo", "https://github.com/owner//repo", "https://github.com/owner/%2e%2e/repo"} {
		g := &recordedGit{}
		c2 := NewCheckouts(root)
		c2.git = g
		if _, err := c2.RemoteBranches(ctx, bad); err == nil || len(g.calls) != 0 {
			t.Fatalf("RemoteBranches(%q) calls=%v err=%v", bad, g.calls, err)
		}
	}
	for _, tc := range []struct{ repo, branch string }{
		{"", "main"}, {"ext::sh -c whoami", "main"}, {"owner/repo", "-f"}, {"owner/repo", "../../main"}, {"owner/repo", "main\n-f"},
	} {
		g := &recordedGit{}
		c2 := NewCheckouts(root)
		c2.git = g
		if _, err := c2.EnsureCheckout(ctx, tc.repo, tc.branch); err == nil || len(g.calls) != 0 {
			t.Fatalf("EnsureCheckout(%q,%q) calls=%v err=%v", tc.repo, tc.branch, g.calls, err)
		}
	}

	git.calls = nil
	git.answer = func(args []string) ([]byte, error) {
		if args[0] == "clone" {
			writeTestFile(t, args[len(args)-1], "README.md", "hello\n")
		} else if args[0] == "rev-parse" {
			return []byte("main\n"), nil
		}
		return nil, nil
	}
	got, err := c.EnsureCheckout(ctx, "owner/repo", "main")
	dest := filepath.Join(root, "github.com", "owner", "repo")
	if err != nil || got.Path != dest || !got.Cloned || got.Branch != "main" || len(git.calls) != 2 {
		t.Fatalf("EnsureCheckout=%+v calls=%+v err=%v", got, git.calls, err)
	}
	staging := git.calls[0].args[len(git.calls[0].args)-1]
	if staging == dest || !samePath(t, filepath.Dir(staging), filepath.Dir(dest)) || readTestFile(t, dest, "README.md") != "hello\n" {
		t.Fatalf("staging=%q dest=%q", staging, dest)
	}
	if _, err := os.Stat(staging); !os.IsNotExist(err) {
		t.Fatalf("staging leftover at %q", staging)
	}
}

func bareOriginAt(t *testing.T, bare string) string {
	t.Helper()
	work := t.TempDir()
	initRepo(t, work)
	commitFile(t, work, "README.md", "hello\n")
	gitCmd(t, work, "branch", "-M", "main")
	gitCmd(t, work, "branch", "alpha")
	_ = os.MkdirAll(filepath.Dir(bare), 0o755)
	gitCmd(t, "", "clone", "--bare", work, bare)
	t.Cleanup(func() { removeGitDirForTest(bare) })
	return bare
}

func githubOrigin(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	origin := bareOriginAt(t, filepath.Join(base, "github.com", "acme", "repo.git"))
	gitCmd(t, origin, "update-ref", "refs/heads/-x", "HEAD")
	cfg := filepath.Join(t.TempDir(), "gitconfig")
	_ = os.WriteFile(cfg, []byte(fmt.Sprintf("[url \"file://%s/github.com/\"]\n\tinsteadOf = https://github.com/\n", base)), 0o600)
	t.Setenv("GIT_CONFIG_GLOBAL", cfg)
	t.Setenv("GIT_CONFIG_SYSTEM", os.DevNull)
	return "acme/repo"
}

type racingGit struct {
	inner  gitRunner
	before func()
}

func (r racingGit) Run(ctx context.Context, dir string, env map[string]string, limit int64, args ...string) ([]byte, error) {
	if len(args) > 0 && args[0] == "clone" {
		r.before()
	}
	return r.inner.Run(ctx, dir, env, limit, args...)
}

func TestCheckoutsRealGitLifecycleAndGuards(t *testing.T) {
	requireGit(t)
	ctx := context.Background()

	t.Run("clone reuse switch dirty foreign blocked failed and empty root", func(t *testing.T) {
		url := "file://localhost" + bareOriginAt(t, filepath.Join(t.TempDir(), "origin.git"))
		canonical, err := CanonicalRemote(url)
		if err != nil {
			t.Fatal(err)
		}
		repo := Repo{Canonical: canonical, CloneURL: url}
		c := NewCheckouts(filepath.Join(t.TempDir(), "checkouts"))
		dest, _ := c.pathFor(canonical)
		_ = os.MkdirAll(filepath.Dir(dest), 0o755)

		if _, err := c.clone(ctx, dest, repo, "no-such-branch"); err == nil {
			t.Fatal("cloned missing branch")
		}
		if entries, err := os.ReadDir(filepath.Dir(dest)); err != nil || len(entries) != 0 {
			t.Fatalf("leftover after failed clone: %v %v", entries, err)
		}

		first, err := c.clone(ctx, dest, repo, "main")
		if err != nil || !first.Cloned || first.Branch != "main" {
			t.Fatalf("first=%+v err=%v", first, err)
		}
		if second, err := c.reuse(ctx, dest, repo, "main"); err != nil || second.Cloned || second.Path != dest {
			t.Fatalf("second=%+v err=%v", second, err)
		}
		if switched, err := c.reuse(ctx, dest, repo, "alpha"); err != nil || switched.Branch != "alpha" {
			t.Fatalf("switched=%+v err=%v", switched, err)
		}
		writeTestFile(t, dest, "wip.txt", "wip\n")
		if _, err := c.reuse(ctx, dest, repo, "main"); err == nil {
			t.Fatal("switched dirty checkout")
		}
		gitCmd(t, dest, "remote", "set-url", "origin", "https://github.com/someone/else.git")
		if _, err := c.reuse(ctx, dest, repo, "main"); err == nil {
			t.Fatal("adopted foreign repo")
		}
		stranger := filepath.Join(c.Root(), "github.com", "owner", "stranger")
		_ = os.MkdirAll(stranger, 0o755)
		if _, err := c.reuse(ctx, stranger, repo, "main"); err == nil {
			t.Fatal("adopted non-checkout dir")
		}
		writeTestFile(t, c.Root(), "github.com/owner/blocked", "file\n")
		if _, err := c.EnsureCheckout(ctx, "owner/blocked", "main"); err == nil {
			t.Fatal("adopted file in checkout path")
		}
		// Existing dir blocks clone without deleting it.
		existing := filepath.Join(filepath.Dir(dest), "existing")
		_ = os.MkdirAll(filepath.Join(existing, ".git"), 0o755)
		if _, err := c.clone(ctx, existing, repo, "main"); err == nil {
			t.Fatal("cloned into existing dir")
		}
		if _, err := os.Stat(filepath.Join(existing, ".git")); err != nil {
			t.Fatal("clone removed preexisting dir")
		}

		t.Chdir(t.TempDir())
		if _, err := NewCheckouts("").EnsureCheckout(ctx, "owner/repo", "main"); err == nil || !strings.Contains(err.Error(), "checkout directory") {
			t.Fatalf("empty root err=%v", err)
		}
		if entries, err := os.ReadDir("."); err != nil || len(entries) != 0 {
			t.Fatalf("empty root wrote %v", entries)
		}
	})

	t.Run("path-like names, symlink escapes, racing clone, and safe RemoteBranches", func(t *testing.T) {
		base := t.TempDir()
		root := filepath.Join(base, "checkouts")
		_ = os.MkdirAll(root, 0o755)
		bareOriginAt(t, filepath.Join(base, "x@y", "z:w"))
		cwd := t.TempDir()
		t.Chdir(cwd)
		bareOriginAt(t, filepath.Join(cwd, "..", "x@y", "z:w"))

		c := NewCheckouts(root)
		for _, err := range []error{
			func() error { _, e := c.RemoteBranches(ctx, "../x@y/z:w"); return e }(),
			func() error { _, e := c.EnsureCheckout(ctx, "../x@y/z:w", "main"); return e }(),
		} {
			if err == nil || !strings.Contains(err.Error(), "is a path on this machine") {
				t.Fatalf("path-like err=%v", err)
			}
		}

		name := githubOrigin(t)
		outside := filepath.Join(base, "elsewhere")
		_ = os.MkdirAll(filepath.Join(root, "github.com"), 0o755)
		_ = os.MkdirAll(outside, 0o755)
		_ = os.Symlink(outside, filepath.Join(root, "github.com", "acme"))
		if _, err := c.EnsureCheckout(ctx, name, "main"); err == nil || !strings.Contains(err.Error(), "outside the checkout root") {
			t.Fatalf("fetch symlink err=%v", err)
		}
		if entries, _ := os.ReadDir(outside); len(entries) != 0 {
			t.Fatalf("wrote outside root: %v", entries)
		}

		outsideRoot := filepath.Join(base, "outside-checkouts")
		r2 := filepath.Join(base, "checkouts2")
		if _, err := NewCheckouts(outsideRoot).EnsureCheckout(ctx, name, "main"); err != nil {
			t.Fatal(err)
		}
		checkedOut := filepath.Join(outsideRoot, "github.com", "acme", "repo")
		link := filepath.Join(r2, "github.com", "acme", "repo")
		_ = os.MkdirAll(filepath.Dir(link), 0o755)
		_ = os.Symlink(checkedOut, link)
		if _, err := NewCheckouts(r2).EnsureCheckout(ctx, name, "alpha"); err == nil || !strings.Contains(err.Error(), "outside the checkout root") {
			t.Fatalf("reuse symlink err=%v", err)
		}
		if !strings.Contains(readTestFile(t, checkedOut, ".git/HEAD"), "refs/heads/main") {
			t.Fatal("symlinked checkout switched branch")
		}

		r3 := filepath.Join(base, "checkouts3")
		dest3 := filepath.Join(r3, "github.com", "acme", "repo")
		c3, other := NewCheckouts(r3), NewCheckouts(r3)
		c3.git = racingGit{inner: c3.git, before: func() {
			if _, err := other.EnsureCheckout(ctx, name, "main"); err != nil {
				t.Errorf("other clone: %v", err)
			}
		}}
		if _, err := c3.EnsureCheckout(ctx, name, "main"); err == nil {
			t.Fatal("adopted racing checkout")
		}
		if entries, _ := os.ReadDir(filepath.Dir(dest3)); len(entries) != 1 || entries[0].Name() != "repo" {
			t.Fatalf("racing left entries=%v", entries)
		}

		rb, err := NewCheckouts(filepath.Join(base, "checkouts4")).RemoteBranches(ctx, name)
		if err != nil || strings.Join(rb.Branches, ",") != "alpha,main" || rb.DefaultBranch != "main" {
			t.Fatalf("RemoteBranches=%+v err=%v", rb, err)
		}
		for _, b := range rb.Branches {
			if _, err := NewCheckouts(filepath.Join(base, "checkouts5-"+b)).EnsureCheckout(ctx, rb.CloneURL, b); err != nil {
				t.Fatalf("EnsureCheckout(%q): %v", b, err)
			}
		}
	})
}
