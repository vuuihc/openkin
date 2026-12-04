package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCheckpointCaptureRestoreAndFork(t *testing.T) {
	ctx := context.Background()
	m, _, meta := prepareWorktree(t,
		[2]string{".gitignore", ".env\n"},
		[2]string{"tracked.txt", "base\n"},
		[2]string{"deleted.txt", "delete me\n"},
	)

	writeTestFile(t, meta.Root, "tracked.txt", "checkpoint\n")
	if err := os.Remove(filepath.Join(meta.Root, "deleted.txt")); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, meta.Root, "new.txt", "new checkpoint\n")
	writeTestFile(t, meta.Root, ".env", "ignored stays local\n")

	cp, err := m.Capture(ctx, meta, testTaskID, 1)
	if err != nil || cp.HeadOID == "" || cp.TreeOID == "" || cp.SizeBytes <= 0 {
		t.Fatalf("cp=%+v err=%v", cp, err)
	}
	objCount := 0
	_ = filepath.WalkDir(filepath.Join(m.stateDir, "checkpoints", testTaskID, "objects"), func(_ string, d os.DirEntry, _ error) error {
		if d != nil && !d.IsDir() {
			objCount++
		}
		return nil
	})
	if objCount == 0 {
		t.Fatal("no private checkpoint objects written")
	}

	const forkID = "01BRANCHNDEKTSV4RRFFQ69G5A"
	forkMeta, err := m.PrepareFork(ctx, forkID, meta, cp)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = m.CleanupPrepared(ctx, forkID, forkMeta) }()
	if forkMeta.Root == meta.Root || readTestFile(t, forkMeta.Root, "tracked.txt") != "checkpoint\n" || readTestFile(t, forkMeta.Root, "new.txt") != "new checkpoint\n" {
		t.Fatalf("fork=%+v", forkMeta)
	}

	writeTestFile(t, meta.Root, "tracked.txt", "after\n")
	writeTestFile(t, meta.Root, "new.txt", "after new\n")
	writeTestFile(t, meta.Root, "later.txt", "later\n")
	writeTestFile(t, meta.Root, ".env", "ignored after\n")
	gitCmd(t, meta.Root, "add", "tracked.txt")
	gitCmd(t, meta.Root, "commit", "-m", "agent commit")

	if err := m.Restore(ctx, meta, testTaskID, cp); err != nil {
		t.Fatal(err)
	}
	if readTestFile(t, meta.Root, "tracked.txt") != "checkpoint\n" ||
		readTestFile(t, meta.Root, "new.txt") != "new checkpoint\n" ||
		readTestFile(t, meta.Root, ".env") != "ignored after\n" {
		t.Fatal("restore mismatch")
	}
	if _, err := os.Stat(filepath.Join(meta.Root, "deleted.txt")); !os.IsNotExist(err) {
		t.Fatal("deleted.txt unexpectedly restored")
	}
	if _, err := os.Stat(filepath.Join(meta.Root, "later.txt")); !os.IsNotExist(err) {
		t.Fatal("later.txt survived clean")
	}
	status := gitOut(t, meta.Root, "status", "--porcelain=v1")
	for _, want := range []string{" M tracked.txt", " D deleted.txt", "?? new.txt"} {
		if !strings.Contains(status, want) {
			t.Fatalf("status missing %q:\n%s", want, status)
		}
	}
}

func TestRestoreTreeOntoCurrentAndRejections(t *testing.T) {
	ctx := context.Background()
	m, src, first := prepareWorktree(t, [2]string{"tracked.txt", "base\n"})
	writeTestFile(t, first.Root, "tracked.txt", "checkpoint\n")
	cp, err := m.Capture(ctx, first, testTaskID, 1)
	if err != nil {
		t.Fatal(err)
	}
	_ = m.CleanupPrepared(ctx, testTaskID, first)

	commitFile(t, src, "later.txt", "current source\n")
	source, err := m.ResolveSource(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	second, err := m.PrepareGeneration(ctx, testTaskID, 2, source)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = m.CleanupPrepared(ctx, testTaskID, second) }()
	headBefore := gitOut(t, second.Root, "rev-parse", "HEAD")

	if err := m.RestoreTreeOntoCurrent(ctx, second, testTaskID, cp); err != nil {
		t.Fatal(err)
	}
	if headAfter := gitOut(t, second.Root, "rev-parse", "HEAD"); headAfter != headBefore || headAfter != source.HeadOID {
		t.Fatalf("HEAD moved: before=%s after=%s source=%s", headBefore, headAfter, source.HeadOID)
	}
	if readTestFile(t, second.Root, "tracked.txt") != "checkpoint\n" || !strings.Contains(gitOut(t, second.Root, "status", "--porcelain=v1"), " M tracked.txt") {
		t.Fatal("checkpoint tree not materialized onto current generation")
	}

	if _, err := m.Capture(ctx, Metadata{Mode: ResolvedShared}, testTaskID, 1); !errors.Is(err, ErrNotIsolated) {
		t.Fatalf("shared err=%v", err)
	}
	f, err := os.Create(filepath.Join(second.Root, "huge.bin"))
	if err != nil {
		t.Fatal(err)
	}
	_ = f.Truncate(MaxCheckpointFileBytes + 1)
	_ = f.Close()
	if _, err := m.Capture(ctx, second, testTaskID, 2); !errors.Is(err, ErrSnapshotTooLarge) {
		t.Fatalf("oversized err=%v", err)
	}
}
