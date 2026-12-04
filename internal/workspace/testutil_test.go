package workspace

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const testTaskID = "01ARZ3NDEKTSV4RRFFQ69G5FAV"

func samePath(t *testing.T, a, b string) bool {
	t.Helper()
	ra, err := filepath.EvalSymlinks(filepath.Clean(a))
	if err != nil {
		ra = filepath.Clean(a)
	}
	rb, err := filepath.EvalSymlinks(filepath.Clean(b))
	if err != nil {
		rb = filepath.Clean(b)
	}
	return ra == rb
}

func requireGit(t *testing.T) string {
	t.Helper()
	path, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not installed")
	}
	return path
}

func gitOut(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(),
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_CONFIG_SYSTEM=/dev/null",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_AUTHOR_NAME=Kin Test",
		"GIT_AUTHOR_EMAIL=kin@test.local",
		"GIT_COMMITTER_NAME=Kin Test",
		"GIT_COMMITTER_EMAIL=kin@test.local",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v in %s: %v\n%s", args, dir, err, out)
	}
	return strings.TrimRight(string(out), "\r\n")
}

func gitCmd(t *testing.T, dir string, args ...string) {
	t.Helper()
	_ = gitOut(t, dir, args...)
}

func removeGitDirForTest(path string) {
	for i := 0; i < 5; i++ {
		_ = filepath.WalkDir(path, func(p string, _ os.DirEntry, err error) error {
			if err == nil {
				_ = os.Chmod(p, 0o700)
			}
			return nil
		})
		if err := os.RemoveAll(path); err == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	_ = os.RemoveAll(path)
}

func initRepo(t *testing.T, dir string) {
	t.Helper()
	gitCmd(t, dir, "init")
	t.Cleanup(func() { removeGitDirForTest(filepath.Join(dir, ".git")) })
	gitCmd(t, dir, "config", "user.email", "kin@test.local")
	gitCmd(t, dir, "config", "user.name", "Kin Test")
	gitCmd(t, dir, "config", "gc.auto", "0")
	gitCmd(t, dir, "config", "maintenance.auto", "false")
}

func writeTestFile(t *testing.T, root, rel, content string) {
	t.Helper()
	path := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readTestFile(t *testing.T, root, rel string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, rel))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func commitFile(t *testing.T, dir, rel, content string) {
	t.Helper()
	writeTestFile(t, dir, rel, content)
	gitCmd(t, dir, "add", rel)
	gitCmd(t, dir, "commit", "-m", "add "+rel)
}

func prepareWorktree(t *testing.T, files ...[2]string) (*Manager, string, Metadata) {
	t.Helper()
	requireGit(t)
	m := NewManager(t.TempDir())
	if err := m.EnsureEmptyHooks(); err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	initRepo(t, src)
	if len(files) == 0 {
		files = [][2]string{{"f.txt", "hello\n"}}
	}
	for _, f := range files {
		commitFile(t, src, f[0], f[1])
	}
	meta, err := m.Prepare(context.Background(), testTaskID, src, ModeWorktree)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.CleanupPrepared(context.Background(), testTaskID, meta) })
	return m, src, meta
}

func pushedCheckout(t *testing.T) string {
	t.Helper()
	src := t.TempDir()
	initRepo(t, src)
	commitFile(t, src, "tracked.txt", "one\n")
	gitCmd(t, src, "branch", "-m", "main")
	remote := filepath.Join(t.TempDir(), "origin.git")
	gitCmd(t, src, "init", "--bare", remote)
	t.Cleanup(func() { removeGitDirForTest(remote) })
	gitCmd(t, src, "remote", "add", "origin", remote)
	gitCmd(t, src, "push", "-q", "-u", "origin", "main")
	gitCmd(t, src, "remote", "set-head", "origin", "main")
	return src
}
