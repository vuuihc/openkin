package node

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func TestWorkspaceChangesAndCommittedBranch(t *testing.T) {
	root := t.TempDir()
	repo := gitRepo(t, filepath.Join(root, "repo"))
	r, conn := repoOn(t, root)

	// Clean checkout returns non-nil empty list.
	clean := putInto[worker.WorkspaceChangesResult](t, r, conn, worker.QueryWorkspaceChanges, worker.WorkspaceChangesParams{Path: repo})
	if clean.Changes == nil || len(clean.Changes) != 0 {
		t.Fatalf("clean = %#v", clean.Changes)
	}

	// Dirty working tree reports modified and added files.
	_ = os.WriteFile(filepath.Join(repo, "README"), []byte("changed\n"), 0o644)
	_ = os.WriteFile(filepath.Join(repo, "NEW.md"), []byte("hello\n"), 0o644)
	dirty := putInto[worker.WorkspaceChangesResult](t, r, conn, worker.QueryWorkspaceChanges, worker.WorkspaceChangesParams{Path: repo})
	status := map[string]string{}
	for _, ch := range dirty.Changes {
		status[ch.Path] = ch.Status
	}
	if status["README"] != "modified" || status["NEW.md"] != "added" {
		t.Fatalf("dirty changes = %v", status)
	}

	// Committed branch ahead of upstream includes committed file.
	gitCmdIn(t, repo, "checkout", "-q", "-b", "feature")
	_ = os.WriteFile(filepath.Join(repo, "feature.txt"), []byte("committed\n"), 0o644)
	gitCmdIn(t, repo, "add", "feature.txt")
	gitCmdIn(t, repo, "commit", "-q", "-m", "feature work")
	gitCmdIn(t, repo, "branch", "--set-upstream-to=main", "feature")
	branch := putInto[worker.WorkspaceChangesResult](t, r, conn, worker.QueryWorkspaceChanges, worker.WorkspaceChangesParams{Path: repo})
	bStatus := map[string]string{}
	for _, ch := range branch.Changes {
		bStatus[ch.Path] = ch.Status
	}
	if bStatus["feature.txt"] != "added" {
		t.Fatalf("branch changes = %v", bStatus)
	}
}

func TestWorkspaceTreeFileGitAndFiles(t *testing.T) {
	root := t.TempDir()
	repo := gitRepo(t, filepath.Join(root, "repo"))
	_ = os.MkdirAll(filepath.Join(repo, "src"), 0o755)
	_ = os.WriteFile(filepath.Join(repo, "src", "main.go"), []byte("package main\n"), 0o644)
	_ = os.WriteFile(filepath.Join(repo, "long.txt"), []byte(strings.Repeat("a", worker.MaxWorkspaceFile+4096)), 0o644)
	_ = os.WriteFile(filepath.Join(repo, "escaped.txt"), []byte(strings.Repeat("<", worker.MaxWorkspaceFile)), 0o644)
	gitCmdIn(t, repo, "remote", "add", "origin", "https://x-access-token:ghp_example@github.com/owner/app.git")
	plain := filepath.Join(root, "notes")
	_ = os.MkdirAll(plain, 0o755)
	r, conn := repoOn(t, root)

	// Tree: root hides .git; subdir lists main.go.
	treeRoot := putInto[worker.WorkspaceTreeResult](t, r, conn, worker.QueryWorkspaceTree, worker.WorkspaceTreeParams{Path: repo})
	names := map[string]string{}
	for _, e := range treeRoot.Entries {
		names[e.Name] = e.Type
	}
	if names["src"] != "tree" || names["README"] != "blob" || names[".git"] != "" {
		t.Fatalf("root tree = %v", names)
	}
	treeSub := putInto[worker.WorkspaceTreeResult](t, r, conn, worker.QueryWorkspaceTree, worker.WorkspaceTreeParams{Path: repo, Dir: "src"})
	if len(treeSub.Entries) != 1 || treeSub.Entries[0].Name != "main.go" {
		t.Fatalf("sub tree = %v", treeSub.Entries)
	}

	// File: normal, truncated, and worst-case escaped bound fitting in one frame.
	readme := putInto[worker.WorkspaceFileResult](t, r, conn, worker.QueryWorkspaceFile, worker.WorkspaceFileParams{Path: repo, File: "README"})
	if readme.Content != "hi\n" || readme.Size != 3 || readme.Truncated {
		t.Fatalf("readme = %+v", readme)
	}
	longRes := putInto[worker.WorkspaceFileResult](t, r, conn, worker.QueryWorkspaceFile, worker.WorkspaceFileParams{Path: repo, File: "long.txt"})
	if !longRes.Truncated || len(longRes.Content) != worker.MaxWorkspaceFile || longRes.Size != int64(worker.MaxWorkspaceFile+4096) {
		t.Fatalf("long = len=%d size=%d truncated=%v", len(longRes.Content), longRes.Size, longRes.Truncated)
	}
	escRes := putInto[worker.WorkspaceFileResult](t, r, conn, worker.QueryWorkspaceFile, worker.WorkspaceFileParams{Path: repo, File: "escaped.txt"})
	if len(escRes.Content) != worker.MaxWorkspaceFile {
		t.Fatalf("escaped len = %d", len(escRes.Content))
	}

	// Git metadata strips credentials and handles non-git & no-git gracefully.
	rawGit := put(t, r, conn, worker.QueryWorkspaceGit, worker.WorkspaceGitParams{Path: repo})
	if rawGit.Error != "" || strings.Contains(string(rawGit.Result), "ghp_") || strings.Contains(string(rawGit.Result), "x-access-token") {
		t.Fatalf("git answer leaked credentials or failed: %+v", rawGit)
	}
	var gitRes worker.WorkspaceGitResult
	_ = rawGit.Into(&gitRes)
	if !gitRes.IsGit || gitRes.Repo != "github.com/owner/app" || gitRes.Branch != "main" || gitRes.Detached || gitRes.HeadOID == "" {
		t.Fatalf("gitRes = %+v", gitRes)
	}
	nonGit := putInto[worker.WorkspaceGitResult](t, r, conn, worker.QueryWorkspaceGit, worker.WorkspaceGitParams{Path: plain})
	if nonGit.IsGit || !strings.Contains(nonGit.Reason, "not a git repository") {
		t.Fatalf("plain git = %+v", nonGit)
	}
	rNoGit, cNoGit := responderOn(t, root)
	noGit := putInto[worker.WorkspaceGitResult](t, rNoGit, cNoGit, worker.QueryWorkspaceGit, worker.WorkspaceGitParams{Path: repo})
	if noGit.IsGit || noGit.Repo != "" || !strings.Contains(noGit.Reason, "no git") {
		t.Fatalf("no-git = %+v", noGit)
	}

	// Files search covers tracked, untracked, and non-nil empty miss.
	tracked := putInto[worker.WorkspaceFilesResult](t, r, conn, worker.QueryWorkspaceFiles, worker.WorkspaceFilesParams{Path: repo, Query: "readme"})
	untracked := putInto[worker.WorkspaceFilesResult](t, r, conn, worker.QueryWorkspaceFiles, worker.WorkspaceFilesParams{Path: repo, Query: "main.go"})
	none := putInto[worker.WorkspaceFilesResult](t, r, conn, worker.QueryWorkspaceFiles, worker.WorkspaceFilesParams{Path: repo, Query: "no-such-file"})
	if len(tracked.Files) != 1 || tracked.Files[0] != "README" ||
		len(untracked.Files) != 1 || untracked.Files[0] != "src/main.go" ||
		none.Files == nil || len(none.Files) != 0 {
		t.Fatalf("files tracked=%v untracked=%v none=%#v", tracked.Files, untracked.Files, none.Files)
	}
}

func TestWorkspaceRefusals(t *testing.T) {
	root := t.TempDir()
	repo := gitRepo(t, filepath.Join(root, "repo"))
	_ = os.WriteFile(filepath.Join(repo, "blob.bin"), []byte{0x00, 0x01, 0xff, 0xfe}, 0o644)
	plain := filepath.Join(root, "plain")
	_ = os.MkdirAll(plain, 0o755)
	outside := gitRepo(t, filepath.Join(t.TempDir(), "elsewhere"))

	for _, tc := range []struct {
		name   string
		noGit  bool
		method string
		params any
		want   string
	}{
		{"changes outside roots", false, worker.QueryWorkspaceChanges, worker.WorkspaceChangesParams{Path: outside}, "not a directory this machine works in"},
		{"changes without git", true, worker.QueryWorkspaceChanges, worker.WorkspaceChangesParams{Path: repo}, "no git"},
		{"file traversal", false, worker.QueryWorkspaceFile, worker.WorkspaceFileParams{Path: repo, File: "../outside.txt"}, "leaves the directory"},
		{"file binary", false, worker.QueryWorkspaceFile, worker.WorkspaceFileParams{Path: repo, File: "blob.bin"}, "UTF-8"},
		{"git outside roots", false, worker.QueryWorkspaceGit, worker.WorkspaceGitParams{Path: outside}, "not a directory this machine works in"},
		{"files outside roots", false, worker.QueryWorkspaceFiles, worker.WorkspaceFilesParams{Path: outside, Query: "readme"}, "not a directory this machine works in"},
		{"files plain dir", false, worker.QueryWorkspaceFiles, worker.WorkspaceFilesParams{Path: plain, Query: "readme"}, "git"},
		{"files missing query", false, worker.QueryWorkspaceFiles, worker.WorkspaceFilesParams{Path: repo}, "query is required"},
		{"files over limit", false, worker.QueryWorkspaceFiles, worker.WorkspaceFilesParams{Path: repo, Query: "readme", Limit: worker.MaxWorkspaceFiles + 1}, "limit"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, conn := repoOn(t, root)
			if tc.noGit {
				r, conn = responderOn(t, root)
			}
			if reason := refusePut(t, r, conn, tc.method, tc.params); !strings.Contains(reason, tc.want) {
				t.Fatalf("refusal = %q, want %q", reason, tc.want)
			}
		})
	}
}
