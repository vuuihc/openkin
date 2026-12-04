package workspace

import (
	"context"
	"os"
	"strings"
	"testing"
)

func TestBranchesAndCheckout(t *testing.T) {
	requireGit(t)
	ctx := context.Background()
	m := NewManager(t.TempDir())

	if st, err := m.ListBranches(ctx, t.TempDir()); err != nil || st.IsGit {
		t.Fatalf("non-git=%+v err=%v", st, err)
	}

	dir := t.TempDir()
	initRepo(t, dir)
	commitFile(t, dir, "README", "hi\n")
	gitCmd(t, dir, "branch", "feature/a")
	gitCmd(t, dir, "branch", "dev")

	st, err := m.ListBranches(ctx, dir)
	if err != nil || !st.IsGit || st.Current == "" || st.Detached {
		t.Fatalf("st=%+v err=%v", st, err)
	}
	names := map[string]bool{}
	var foundCurrent bool
	for _, b := range st.Branches {
		names[b.Name] = true
		if b.Name == st.Current && b.Current {
			foundCurrent = true
		}
	}
	if !names["dev"] || !names["feature/a"] || !foundCurrent {
		t.Fatalf("branches=%+v", st.Branches)
	}

	if cur, err := m.CurrentBranch(ctx, dir); err != nil || cur == "" {
		t.Fatalf("current=%q err=%v", cur, err)
	}
	origBranch := st.Current

	if err := m.CheckoutBranch(ctx, dir, "dev"); err != nil {
		t.Fatal(err)
	}
	if cur, _ := m.CurrentBranch(ctx, dir); cur != "dev" {
		t.Fatalf("current=%q want dev", cur)
	}
	if err := m.CheckoutBranch(ctx, dir, "does-not-exist"); err == nil {
		t.Fatal("expected missing branch error")
	}

	writeTestFile(t, dir, "dirty.txt", "x\n")
	if err := m.CheckoutBranch(ctx, dir, origBranch); err != ErrDirtySource {
		t.Fatalf("err=%v want ErrDirtySource", err)
	}

	gitCmd(t, dir, "checkout", "--detach", "HEAD")
	if cur, err := m.CurrentBranch(ctx, dir); err != nil || cur != "" {
		t.Fatalf("detached=%q err=%v", cur, err)
	}

	for _, tc := range []struct {
		name string
		ok   bool
	}{
		{"main", true}, {"feature/foo", true}, {"", false}, {"-evil", false},
		{"foo..bar", false}, {"refs/heads/main", false}, {"remote:main", false}, {"has\x00nul", false},
	} {
		if err := validateBranchName(tc.name); (err == nil) != tc.ok {
			t.Errorf("%q: err=%v wantOK=%v", tc.name, err, tc.ok)
		}
	}

	got := parseBranchList([]byte("main\x00*\ndev\x00 \nfeature/a\x00\n"), "main")
	if len(got) != 3 || !got[0].Current || got[0].Name != "main" {
		t.Fatalf("parseBranchList=%+v", got)
	}
}

func TestCreateAndPushBranch(t *testing.T) {
	requireGit(t)
	ctx := context.Background()
	m := NewManager(t.TempDir())

	if err := m.CreateBranch(ctx, t.TempDir(), "kin/task/t1/g1"); err == nil {
		t.Fatal("expected error outside repository")
	}

	dir := t.TempDir()
	initRepo(t, dir)
	commitFile(t, dir, "README", "hi\n")
	gitCmd(t, dir, "branch", "feature/a")
	head := gitOut(t, dir, "rev-parse", "HEAD")

	if err := m.CreateBranch(ctx, dir, "feature/a"); err == nil || !strings.Contains(err.Error(), "exists") {
		t.Fatalf("existing branch err=%v", err)
	}
	if cur, _ := m.CurrentBranch(ctx, dir); cur == "feature/a" {
		t.Fatal("switched to preexisting branch")
	}
	for _, bad := range []string{"", "-b", "refs/heads/x", "a..b", "a:b", `a\b`} {
		if err := m.CreateBranch(ctx, dir, bad); err == nil {
			t.Fatalf("accepted invalid branch %q", bad)
		}
	}

	writeTestFile(t, dir, "README", "hi\nand more\n")
	if err := m.CreateBranch(ctx, dir, "kin/task/t1/g1"); err != nil {
		t.Fatal(err)
	}
	if cur, _ := m.CurrentBranch(ctx, dir); cur != "kin/task/t1/g1" ||
		gitOut(t, dir, "rev-parse", "HEAD") != head ||
		!strings.Contains(gitOut(t, dir, "status", "--porcelain=v1"), "README") {
		t.Fatalf("CreateBranch lost head or uncommitted work")
	}

	origin := t.TempDir()
	gitCmd(t, origin, "init", "--bare", "--initial-branch=main", ".")
	t.Cleanup(func() { removeGitDirForTest(origin) })
	gitCmd(t, dir, "remote", "add", "origin", origin)

	if err := m.PushBranch(ctx, dir, "kin/task/t1/g1"); err != nil {
		t.Fatal(err)
	}
	if got := gitOut(t, origin, "rev-parse", "refs/heads/kin/task/t1/g1"); got != head {
		t.Fatalf("origin=%q want %q", got, head)
	}
	if facts, err := m.InspectGit(ctx, dir); err != nil || facts.Upstream != "origin/kin/task/t1/g1" {
		t.Fatalf("facts=%+v err=%v", facts, err)
	}

	// Non-fast-forward push fails without moving remote.
	other := t.TempDir()
	gitCmd(t, other, "clone", "-b", "kin/task/t1/g1", origin, ".")
	gitCmd(t, other, "config", "user.email", "kin@test.local")
	gitCmd(t, other, "config", "user.name", "Kin Test")
	commitFile(t, other, "OTHER", "theirs\n")
	gitCmd(t, other, "push", "origin", "HEAD:refs/heads/kin/task/t1/g1")
	before := gitOut(t, origin, "rev-parse", "refs/heads/kin/task/t1/g1")
	if err := m.PushBranch(ctx, dir, "kin/task/t1/g1"); err == nil {
		t.Fatal("expected non-fast-forward push refusal")
	}
	if got := gitOut(t, origin, "rev-parse", "refs/heads/kin/task/t1/g1"); got != before {
		t.Fatalf("origin moved from %q to %q", before, got)
	}
	_ = os.RemoveAll(other)
}
