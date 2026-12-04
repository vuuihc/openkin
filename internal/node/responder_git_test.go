package node

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func currentBranchOn(t *testing.T, dir string) string {
	t.Helper()
	out, err := exec.Command("git", "-C", dir, "symbolic-ref", "--short", "HEAD").Output()
	if err != nil {
		t.Fatalf("read branch of %s: %v", dir, err)
	}
	return strings.TrimSpace(string(out))
}

func TestGitBranchesAndCheckout(t *testing.T) {
	root := t.TempDir()
	dir := gitRepo(t, filepath.Join(root, "checkout"))
	r, conn := repoOn(t, root)

	found := putInto[worker.GitBranchesResult](t, r, conn, worker.QueryGitBranches, worker.GitBranchesParams{Path: dir})
	names := make([]string, len(found.Branches))
	for i, b := range found.Branches {
		names[i] = b.Name
		if b.Name == "main" && !b.Current {
			t.Error("main not marked current")
		}
	}
	if !found.IsGit || found.Current != "main" || strings.Join(names, ",") != "dev,main" {
		t.Fatalf("branches = %+v", found)
	}

	nonRepo := putInto[worker.GitBranchesResult](t, r, conn, worker.QueryGitBranches, worker.GitBranchesParams{Path: root})
	if nonRepo.IsGit || nonRepo.Branches == nil {
		t.Fatalf("nonRepo = %+v", nonRepo)
	}

	switched := putInto[worker.GitCheckoutResult](t, r, conn, worker.QueryGitCheckout, worker.GitCheckoutParams{Path: dir, Branch: "dev"})
	if switched.Current != "dev" || currentBranchOn(t, dir) != "dev" {
		t.Fatalf("switched=%+v actual=%q", switched, currentBranchOn(t, dir))
	}
}

func TestGitBranchesAndCheckoutRefusals(t *testing.T) {
	root := t.TempDir()
	dir := gitRepo(t, filepath.Join(root, "checkout"))
	outside := gitRepo(t, filepath.Join(t.TempDir(), "elsewhere"))
	link := filepath.Join(root, "shortcut")
	hasSymlink := os.Symlink(outside, link) == nil

	for _, tc := range []struct {
		name   string
		noGit  bool
		method string
		params any
		want   string
		skip   bool
	}{
		{"branches outside roots", false, worker.QueryGitBranches, worker.GitBranchesParams{Path: outside}, "this machine works in", false},
		{"branches escaping symlink", false, worker.QueryGitBranches, worker.GitBranchesParams{Path: link}, "", !hasSymlink},
		{"branches missing dir", false, worker.QueryGitBranches, worker.GitBranchesParams{Path: filepath.Join(root, "nope")}, "", false},
		{"branches without git", true, worker.QueryGitBranches, worker.GitBranchesParams{Path: root}, "", false},
		{"checkout outside roots", false, worker.QueryGitCheckout, worker.GitCheckoutParams{Path: outside, Branch: "dev"}, "", false},
		{"checkout option branch", false, worker.QueryGitCheckout, worker.GitCheckoutParams{Path: dir, Branch: "--force"}, "", false},
		{"checkout missing branch", false, worker.QueryGitCheckout, worker.GitCheckoutParams{Path: dir, Branch: "no-such-branch"}, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.skip {
				t.Skip("symlinks unavailable")
			}
			r, conn := repoOn(t, root)
			if tc.noGit {
				r, conn = responderOn(t, root)
			}
			reason := refusePut(t, r, conn, tc.method, tc.params)
			if tc.want != "" && !strings.Contains(reason, tc.want) {
				t.Fatalf("reason = %q, want %q", reason, tc.want)
			}
		})
	}
	if currentBranchOn(t, outside) != "main" || currentBranchOn(t, dir) != "main" {
		t.Fatal("refused checkout moved branch")
	}
}
