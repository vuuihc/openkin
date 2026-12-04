package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrepareGenerationAndCleanup(t *testing.T) {
	requireGit(t)
	ctx := context.Background()

	t.Run("auto nested clean creates worktree and cleans up", func(t *testing.T) {
		state := t.TempDir()
		m := NewManager(state)
		root := t.TempDir()
		initRepo(t, root)
		commitFile(t, root, "sub/a.txt", "hello\n")

		meta, err := m.Prepare(ctx, testTaskID, filepath.Join(root, "sub"), ModeAuto)
		if err != nil {
			t.Fatal(err)
		}
		wantRoot := filepath.Join(state, "worktrees", testTaskID+"-g1")
		if meta.Mode != ResolvedWorktree || !samePath(t, meta.Root, wantRoot) ||
			meta.Branch != "kin/task/"+strings.ToLower(testTaskID)+"/g1" ||
			meta.Scope != "sub" || !samePath(t, meta.Cwd, filepath.Join(wantRoot, "sub")) {
			t.Fatalf("meta=%+v", meta)
		}
		if res, err := m.Probe(ctx, root); err != nil || res.Dirty {
			t.Fatalf("source probe=%+v err=%v", res, err)
		}
		if err := m.CleanupPrepared(ctx, testTaskID, meta); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(meta.Root); !os.IsNotExist(err) {
			t.Fatal("worktree still exists")
		}
		if out, _ := m.git.Run(ctx, root, nil, ControlStdoutLimit, "branch", "--list", meta.Branch); strings.TrimSpace(string(out)) != "" {
			t.Fatalf("branch still listed: %q", out)
		}
	})

	t.Run("auto falls back to shared when dirty or unisolatable", func(t *testing.T) {
		for _, tc := range []struct {
			name    string
			build   func(*testing.T) string
			refused error
		}{
			{"dirty", func(t *testing.T) string {
				d := t.TempDir()
				initRepo(t, d)
				commitFile(t, d, "f.txt", "a\n")
				writeTestFile(t, d, "f.txt", "dirty\n")
				return d
			}, nil},
			{"non-git", func(t *testing.T) string { return t.TempDir() }, ErrNotGit},
			{"unborn", func(t *testing.T) string {
				d := t.TempDir()
				initRepo(t, d)
				return d
			}, ErrNoHead},
			{"bare", func(t *testing.T) string {
				d := t.TempDir()
				gitCmd(t, d, "init", "--bare")
				return d
			}, ErrBareRepository},
		} {
			t.Run(tc.name, func(t *testing.T) {
				m := NewManager(t.TempDir())
				dir := tc.build(t)
				if tc.refused != nil {
					if _, err := m.ResolveSource(ctx, dir); !errors.Is(err, ErrNoHead) {
						t.Fatalf("ResolveSource=%v want ErrNoHead", err)
					}
				}
				meta, err := m.Prepare(ctx, testTaskID, dir, ModeAuto)
				if err != nil || meta.Mode != ResolvedShared || !samePath(t, meta.Cwd, dir) {
					t.Fatalf("meta=%+v err=%v", meta, err)
				}
				if tc.refused != nil {
					if _, err := m.Prepare(ctx, "01ARZ3NDEKTSV4RRFFQ69G5FAW", dir, ModeWorktree); !errors.Is(err, tc.refused) {
						t.Fatalf("explicit=%v want %v", err, tc.refused)
					}
				}
			})
		}
	})

	t.Run("explicit shared, dirty-source worktree, and generation adoption", func(t *testing.T) {
		state := t.TempDir()
		m := NewManager(state)
		dir := t.TempDir()
		initRepo(t, dir)
		commitFile(t, dir, "f.txt", "clean\n")
		writeTestFile(t, dir, "f.txt", "dirty-in-source\n")

		shared, err := m.Prepare(ctx, testTaskID, dir, ModeShared)
		if err != nil || shared.Mode != ResolvedShared || shared.BaseOID == "" {
			t.Fatalf("shared=%+v err=%v", shared, err)
		}
		wt, err := m.Prepare(ctx, testTaskID, dir, ModeWorktree)
		if err != nil || wt.Mode != ResolvedWorktree || readTestFile(t, wt.Root, "f.txt") != "clean\n" {
			t.Fatalf("wt=%+v err=%v", wt, err)
		}
		_ = m.CleanupPrepared(ctx, testTaskID, wt)

		cleanDir := t.TempDir()
		initRepo(t, cleanDir)
		commitFile(t, cleanDir, "file.txt", "content\n")
		src, err := m.ResolveSource(ctx, cleanDir)
		if err != nil {
			t.Fatal(err)
		}
		g2, err := m.PrepareGeneration(ctx, testTaskID, 2, src)
		if err != nil {
			t.Fatal(err)
		}
		defer m.CleanupPrepared(ctx, testTaskID, g2)
		adopted, err := m.PrepareGeneration(ctx, testTaskID, 2, src)
		if err != nil || adopted.Root != g2.Root || adopted.Branch != g2.Branch || adopted.BaseOID != g2.BaseOID {
			t.Fatalf("adopted=%+v g2=%+v err=%v", adopted, g2, err)
		}
	})

	t.Run("validation and cleanup guards", func(t *testing.T) {
		state := t.TempDir()
		m := NewManager(state)
		dir := t.TempDir()
		initRepo(t, dir)
		commitFile(t, dir, "f.txt", "a\n")

		if _, err := m.Prepare(ctx, testTaskID, dir, RequestedMode("weird")); !errors.Is(err, ErrInvalidMode) {
			t.Fatalf("invalid mode=%v", err)
		}
		if _, err := m.Prepare(ctx, "not-a-ulid", dir, ModeWorktree); !errors.Is(err, ErrInvalidTaskID) {
			t.Fatalf("invalid task=%v", err)
		}
		pre := filepath.Join(state, "worktrees", testTaskID+"-g1")
		writeTestFile(t, pre, "marker", "x")
		if _, err := m.Prepare(ctx, testTaskID, dir, ModeWorktree); !errors.Is(err, ErrWorktreeExists) {
			t.Fatalf("preexisting=%v", err)
		}
		if readTestFile(t, pre, "marker") != "x" {
			t.Fatal("preexisting dir modified")
		}
		if err := m.CleanupPrepared(ctx, testTaskID, Metadata{Mode: ResolvedShared}); !errors.Is(err, ErrNotIsolated) {
			t.Fatalf("cleanup shared=%v", err)
		}
		if err := m.CleanupPrepared(ctx, testTaskID, Metadata{Mode: ResolvedWorktree, Root: filepath.Join(t.TempDir(), "out"), SourceRoot: t.TempDir(), Branch: "kin/task/x"}); !errors.Is(err, ErrNotIsolated) {
			t.Fatalf("cleanup outside=%v", err)
		}
		if (Metadata{Cwd: "/a"}).EffectiveCwd("/b") != "/a" || (Metadata{}).EffectiveCwd("/b") != "/b" {
			t.Fatal("EffectiveCwd mismatch")
		}
	})
}
