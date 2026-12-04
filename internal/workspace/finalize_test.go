package workspace

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFinalizeAndRelease(t *testing.T) {
	ctx := context.Background()

	t.Run("fast-forward suppresses hooks and release is idempotent", func(t *testing.T) {
		m, src, meta := prepareWorktree(t)
		hooksDir := filepath.Join(src, ".git", "hooks")
		_ = os.MkdirAll(hooksDir, 0o755)
		marker := filepath.Join(src, "HOOK_RAN_MARKER")
		_ = os.WriteFile(filepath.Join(hooksDir, "post-merge"), []byte("#!/bin/sh\necho x > "+marker+"\n"), 0o755)

		commitFile(t, meta.Root, "f.txt", "hello from workspace\n")
		insp, err := m.InspectFinalizable(ctx, meta)
		if err != nil || insp.HeadOID == "" || insp.TreeOID == "" || insp.Dirty {
			t.Fatalf("insp=%+v err=%v", insp, err)
		}
		if oid, err := m.FinalizeFastForward(ctx, meta, "main"); err != nil || oid == "" {
			t.Fatalf("FinalizeFastForward=%q err=%v", oid, err)
		}
		if _, err := os.Stat(marker); err == nil {
			t.Fatal("repository hook ran")
		}
		if err := m.Release(ctx, meta); err != nil {
			t.Fatal(err)
		}
		if err := m.Release(ctx, meta); err != nil {
			t.Fatalf("second release not idempotent: %v", err)
		}
		if _, err := os.Stat(meta.Root); !os.IsNotExist(err) {
			t.Fatal("worktree still exists")
		}
	})

	t.Run("rejects uncommitted workspace", func(t *testing.T) {
		m, _, meta := prepareWorktree(t)
		writeTestFile(t, meta.Root, "f.txt", "dirty\n")
		if _, err := m.InspectFinalizable(ctx, meta); err == nil || !strings.Contains(err.Error(), "uncommitted") {
			t.Fatalf("err=%v", err)
		}
	})

	t.Run("rejects dirty source", func(t *testing.T) {
		m, src, meta := prepareWorktree(t)
		commitFile(t, meta.Root, "f.txt", "hello from workspace\n")
		writeTestFile(t, src, "f.txt", "dirty source\n")
		if _, err := m.FinalizeFastForward(ctx, meta, "main"); err == nil || !strings.Contains(err.Error(), "dirty") {
			t.Fatalf("err=%v", err)
		}
	})

	t.Run("blocks non-fast-forward without moving source", func(t *testing.T) {
		m, src, meta := prepareWorktree(t)
		commitFile(t, src, "other.txt", "external\n")
		commitFile(t, meta.Root, "f.txt", "hello from workspace\n")
		before := gitOut(t, src, "rev-parse", "HEAD")
		if _, err := m.FinalizeFastForward(ctx, meta, "main"); err == nil {
			t.Fatal("expected non-fast-forward error")
		}
		if after := gitOut(t, src, "rev-parse", "HEAD"); after != before {
			t.Fatal("source HEAD changed")
		}
	})

	t.Run("release before snapshot and changed head after snapshot", func(t *testing.T) {
		m, _, meta := prepareWorktree(t)
		commitFile(t, meta.Root, "f.txt", "v2\n")
		insp, err := m.InspectFinalizable(ctx, meta)
		if err != nil {
			t.Fatal(err)
		}
		base, err := m.InspectIntegrationTarget(ctx, meta, "main")
		if err != nil {
			t.Fatal(err)
		}
		commitFile(t, meta.Root, "extra.txt", "extra\n")
		if _, err := m.FastForward(ctx, meta, "main", base, insp.HeadOID); err == nil || !strings.Contains(err.Error(), "HEAD changed after snapshot") {
			t.Fatalf("err=%v", err)
		}
		if err := m.Release(ctx, meta); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(meta.Root); !os.IsNotExist(err) {
			t.Fatal("worktree still exists")
		}
	})

	t.Run("IsAncestor", func(t *testing.T) {
		requireGit(t)
		m := NewManager(t.TempDir())
		src := t.TempDir()
		initRepo(t, src)
		commitFile(t, src, "first.txt", "first\n")
		first := gitOut(t, src, "rev-parse", "HEAD")
		commitFile(t, src, "second.txt", "second\n")
		second := gitOut(t, src, "rev-parse", "HEAD")
		meta := Metadata{SourceRoot: src}
		if ok, err := m.IsAncestor(ctx, meta, first, second); err != nil || !ok {
			t.Fatalf("first->second ok=%v err=%v", ok, err)
		}
		if ok, err := m.IsAncestor(ctx, meta, second, first); err != nil || ok {
			t.Fatalf("second->first ok=%v err=%v", ok, err)
		}
	})
}
