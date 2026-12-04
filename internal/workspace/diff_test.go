package workspace

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func statusByPath(changes []Change) map[string]string {
	out := make(map[string]string, len(changes))
	for _, c := range changes {
		out[c.Path] = c.Status
	}
	return out
}

func TestLiveTreeAndFileOps(t *testing.T) {
	ctx := context.Background()

	t.Run("worktree rw and live tree", func(t *testing.T) {
		m, _, meta := prepareWorktree(t, [2]string{"tracked.txt", "source\n"})
		writeTestFile(t, meta.Root, "tracked.txt", "worktree\n")
		writeTestFile(t, meta.Root, "untracked.txt", "new\n")

		entries, truncated, err := m.ListLiveTree(ctx, meta, ".")
		if err != nil || truncated {
			t.Fatalf("entries=%+v truncated=%v err=%v", entries, truncated, err)
		}
		names := map[string]bool{}
		for _, e := range entries {
			names[e.Name] = true
		}
		if !names["tracked.txt"] || !names["untracked.txt"] {
			t.Fatalf("entries=%+v", entries)
		}
		if got, err := m.ReadLiveFile(ctx, meta, "tracked.txt"); err != nil || string(got) != "worktree\n" {
			t.Fatalf("read=%q err=%v", got, err)
		}
		if got, err := m.WriteLiveFile(ctx, meta, "tracked.txt", "edited\n"); err != nil || string(got) != "edited\n" {
			t.Fatalf("write=%q err=%v", got, err)
		}
		if readTestFile(t, meta.Root, "tracked.txt") != "edited\n" {
			t.Fatal("write did not persist")
		}
	})

	t.Run("ResolveSource records branch not scope and CapturePrepared gen 2", func(t *testing.T) {
		requireGit(t)
		m := NewManager(t.TempDir())
		_ = m.EnsureEmptyHooks()
		src := t.TempDir()
		initRepo(t, src)
		commitFile(t, src, "sub/file.txt", "content\n")

		subMeta, err := m.ResolveSource(ctx, filepath.Join(src, "sub"))
		if err != nil || subMeta.Scope != "sub" || subMeta.TargetBranch != "main" {
			t.Fatalf("ResolveSource=%+v err=%v", subMeta, err)
		}
		rootMeta, err := m.ResolveSource(ctx, src)
		if err != nil {
			t.Fatal(err)
		}
		wt, err := m.PrepareGeneration(ctx, testTaskID, 2, rootMeta)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = m.CleanupPrepared(ctx, testTaskID, wt) }()
		if _, err := m.CapturePrepared(ctx, wt, testTaskID); err != nil {
			t.Fatalf("CapturePrepared=%v", err)
		}
	})

	t.Run("security scope limits and .git hiding", func(t *testing.T) {
		root := t.TempDir()
		outside := filepath.Join(t.TempDir(), "secret.txt")
		_ = os.WriteFile(outside, []byte("secret"), 0o600)
		_ = os.Symlink(outside, filepath.Join(root, "escape"))
		writeTestFile(t, root, "large.txt", strings.Repeat("x", liveFileLimit+1))
		writeTestFile(t, root, "sub/note.txt", "original")
		writeTestFile(t, root, "outside.txt", "outside")
		writeTestFile(t, root, ".git/config", "secret")
		_ = os.MkdirAll(filepath.Join(root, "empty"), 0o700)

		m := NewManager(t.TempDir())
		full := Metadata{Mode: ResolvedWorktree, Root: root, Scope: "."}
		scoped := Metadata{Mode: ResolvedWorktree, Root: root, Scope: "sub"}

		for _, tc := range []struct {
			meta Metadata
			path string
		}{
			{full, "escape"}, {full, "large.txt"}, {full, ".git/config"}, {full, ".GIT/config"},
			{full, "sub/.git/config"}, {scoped, "outside.txt"}, {scoped, "sub"},
		} {
			if _, err := m.ReadLiveFile(ctx, tc.meta, tc.path); err == nil {
				t.Errorf("ReadLiveFile(%q) expected error", tc.path)
			}
		}
		for _, tc := range []struct {
			meta Metadata
			path string
			body string
		}{
			{full, "escape", "x"}, {full, ".git/config", "x"}, {full, ".GIT/config", "x"},
			{full, "sub/.git/config", "x"}, {scoped, "outside.txt", "x"}, {scoped, "sub", "x"},
			{scoped, "sub/note.txt", "changed\x00content"}, {scoped, "sub/note.txt", strings.Repeat("x", liveFileLimit+1)},
		} {
			if _, err := m.WriteLiveFile(ctx, tc.meta, tc.path, tc.body); err == nil {
				t.Errorf("WriteLiveFile(%q) expected error", tc.path)
			}
		}
		if readTestFile(t, root, "sub/note.txt") != "original" {
			t.Fatal("rejected write mutated file")
		}

		entries, truncated, err := m.ListLiveTree(ctx, full, ".")
		if err != nil || truncated {
			t.Fatalf("ListLiveTree(.) err=%v trunc=%v", err, truncated)
		}
		for _, e := range entries {
			if strings.EqualFold(e.Name, ".git") {
				t.Fatalf(".git leaked in tree: %+v", entries)
			}
		}
		if empty, trunc, err := m.ListLiveTree(ctx, full, "empty"); err != nil || trunc || len(empty) != 0 {
			t.Fatalf("empty dir: %+v trunc=%v err=%v", empty, trunc, err)
		}
	})

	t.Run("tree truncation", func(t *testing.T) {
		root := t.TempDir()
		for i := 0; i < liveTreeLimit+1; i++ {
			writeTestFile(t, root, fmt.Sprintf("file-%03d.txt", i), "x")
		}
		entries, truncated, err := NewManager(t.TempDir()).ListLiveTree(ctx, Metadata{Mode: ResolvedShared, Root: root, Scope: "."}, ".")
		if err != nil || !truncated || len(entries) != liveTreeLimit {
			t.Fatalf("len=%d trunc=%v err=%v", len(entries), truncated, err)
		}
	})

	t.Run("OpenLiveFile and ReadLiveFileRaw", func(t *testing.T) {
		root := t.TempDir()
		m := NewManager(t.TempDir())
		meta := Metadata{Mode: ResolvedWorktree, Root: root, Scope: "."}

		big := bytes.Repeat([]byte{0x2a}, int(rawFileLimit)+1)
		_ = os.WriteFile(filepath.Join(root, "talk.mp4"), big, 0o600)
		f, info, err := m.OpenLiveFile(ctx, meta, "talk.mp4")
		if err != nil || info.Size() != int64(len(big)) {
			t.Fatalf("OpenLiveFile=%v err=%v", info, err)
		}
		got := make([]byte, len(big))
		_, err = io.ReadFull(f, got)
		_ = f.Close()
		if err != nil || !bytes.Equal(got, big) {
			t.Fatalf("stream mismatch err=%v", err)
		}

		outside := filepath.Join(t.TempDir(), "secret.bin")
		_ = os.WriteFile(outside, []byte("secret"), 0o600)
		_ = os.Symlink(outside, filepath.Join(root, "escape.bin"))
		if _, _, err := m.OpenLiveFile(ctx, meta, "."); err == nil {
			t.Fatal("expected directory refusal")
		}
		if _, _, err := m.OpenLiveFile(ctx, meta, "escape.bin"); err == nil {
			t.Fatal("expected symlink refusal")
		}

		png := []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
		_ = os.WriteFile(filepath.Join(root, "shot.png"), png, 0o600)
		if _, err := m.ReadLiveFile(ctx, meta, "shot.png"); err == nil {
			t.Fatal("expected text path to reject image")
		}
		if raw, err := m.ReadLiveFileRaw(ctx, meta, "shot.png"); err != nil || !bytes.Equal(raw, png) {
			t.Fatalf("ReadLiveFileRaw=%v err=%v", len(raw), err)
		}
		mid := bytes.Repeat([]byte{0x89}, liveFileLimit+1)
		_ = os.WriteFile(filepath.Join(root, "mid.png"), mid, 0o600)
		if _, err := m.ReadLiveFile(ctx, meta, "mid.png"); err == nil {
			t.Fatal("expected text path cap")
		}
		if raw, err := m.ReadLiveFileRaw(ctx, meta, "mid.png"); err != nil || len(raw) != len(mid) {
			t.Fatalf("raw mid=%d err=%v", len(raw), err)
		}
		if _, err := m.ReadLiveFileRaw(ctx, meta, "escape.bin"); err == nil {
			t.Fatal("expected raw symlink refusal")
		}
		_ = os.WriteFile(filepath.Join(root, "huge.png"), make([]byte, rawFileLimit+1), 0o600)
		if _, err := m.ReadLiveFileRaw(ctx, meta, "huge.png"); !errors.Is(err, ErrOutputTooLarge) {
			t.Fatalf("oversized raw err=%v", err)
		}
	})
}

func TestLiveFileIOResistsAncestorSymlinkSwap(t *testing.T) {
	root := t.TempDir()
	liveDir, parkedDir, outsideDir := filepath.Join(root, "live"), filepath.Join(root, "live-parked"), t.TempDir()
	_ = os.Mkdir(liveDir, 0o700)
	_ = os.WriteFile(filepath.Join(liveDir, "note.txt"), []byte("inside"), 0o600)
	outsidePath := filepath.Join(outsideDir, "note.txt")
	_ = os.WriteFile(outsidePath, []byte("outside"), 0o600)
	_ = os.WriteFile(filepath.Join(outsideDir, "outside-only.txt"), []byte("secret"), 0o600)

	stop, swapErr, done := make(chan struct{}), make(chan error, 1), make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			default:
			}
			for _, fn := range []func() error{
				func() error { return os.Rename(liveDir, parkedDir) },
				func() error { return os.Symlink(outsideDir, liveDir) },
				func() error { runtime.Gosched(); return os.Remove(liveDir) },
				func() error { return os.Rename(parkedDir, liveDir) },
			} {
				if err := fn(); err != nil {
					swapErr <- err
					return
				}
			}
			runtime.Gosched()
		}
	}()

	m := NewManager(t.TempDir())
	meta := Metadata{Mode: ResolvedWorktree, Root: root, Scope: "."}
	for i := 0; i < 2000; i++ {
		if data, err := m.ReadLiveFile(context.Background(), meta, "live/note.txt"); err == nil && string(data) == "outside" {
			close(stop)
			<-done
			t.Fatal("read escaped workspace")
		}
		if entries, _, err := m.ListLiveTree(context.Background(), meta, "live"); err == nil {
			for _, e := range entries {
				if e.Name == "outside-only.txt" {
					close(stop)
					<-done
					t.Fatal("listed files outside workspace")
				}
			}
		}
		_, _ = m.WriteLiveFile(context.Background(), meta, "live/note.txt", fmt.Sprintf("inside-%d", i))
	}
	close(stop)
	<-done
	select {
	case err := <-swapErr:
		t.Fatalf("swap ancestor: %v", err)
	default:
	}
	if readTestFile(t, outsideDir, "note.txt") != "outside" {
		t.Fatal("write escaped workspace")
	}
}

func TestLiveSnapshotAndTreeChanges(t *testing.T) {
	ctx := context.Background()

	t.Run("live changes modify delete add rename", func(t *testing.T) {
		m, _, meta := prepareWorktree(t,
			[2]string{"keep.txt", "keep\n"},
			[2]string{"delete_me.txt", "bye\n"},
			[2]string{"old_name.txt", "old\n"},
		)
		writeTestFile(t, meta.Root, "keep.txt", "modified\n")
		_ = os.Remove(filepath.Join(meta.Root, "delete_me.txt"))
		writeTestFile(t, meta.Root, "new.txt", "new\n")
		_ = os.Rename(filepath.Join(meta.Root, "old_name.txt"), filepath.Join(meta.Root, "new_name.txt"))
		gitCmd(t, meta.Root, "add", "-A")

		changes, err := m.ListLiveChanges(ctx, meta)
		if err != nil {
			t.Fatal(err)
		}
		st := statusByPath(changes)
		if st["keep.txt"] != "modified" || st["delete_me.txt"] != "deleted" || st["new.txt"] != "added" || st["new_name.txt"] != "renamed" {
			t.Fatalf("changes=%+v", changes)
		}
	})

	t.Run("released snapshot diff and read", func(t *testing.T) {
		m, _, meta := prepareWorktree(t, [2]string{"f.txt", "hello\n"})
		commitFile(t, meta.Root, "f.txt", "hello from workspace\n")
		insp, err := m.InspectFinalizable(ctx, meta)
		if err != nil {
			t.Fatal(err)
		}
		base, err := m.InspectIntegrationTarget(ctx, meta, "main")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := m.ReadSnapshotFile(ctx, testTaskID, meta, insp.TreeOID, "../../../etc/passwd"); err == nil {
			t.Fatal("expected traversal error")
		}
		_ = m.Release(ctx, meta)

		if changes, err := m.ListSnapshotChanges(ctx, testTaskID, meta, base, insp.TreeOID); err != nil || statusByPath(changes)["f.txt"] != "modified" {
			t.Fatalf("snapshot changes=%+v err=%v", changes, err)
		}
		if got, err := m.ReadSnapshotFile(ctx, testTaskID, meta, insp.TreeOID, "f.txt"); err != nil || string(got) != "hello from workspace\n" {
			t.Fatalf("final=%q err=%v", got, err)
		}
		if got, err := m.ReadSnapshotFile(ctx, testTaskID, meta, meta.BaseOID+"^{tree}", "f.txt"); err != nil || string(got) != "hello\n" {
			t.Fatalf("base=%q err=%v", got, err)
		}
		if _, err := m.ReadSnapshotFile(ctx, testTaskID, meta, strings.Repeat("d", 40), "f.txt"); err == nil {
			t.Fatal("expected missing tree OID error")
		}
	})

	t.Run("ListTreeChanges and parseNumstat", func(t *testing.T) {
		m, _, meta := prepareWorktree(t, [2]string{"kept.txt", "one\ntwo\nthree\n"}, [2]string{"gone.txt", "bye\n"})
		base, err := m.Capture(ctx, meta, testTaskID, 1)
		if err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, meta.Root, "kept.txt", "one\nTWO\n")
		writeTestFile(t, meta.Root, "made-by-sed.txt", "new\n")
		_ = os.Remove(filepath.Join(meta.Root, "gone.txt"))
		head, err := m.Capture(ctx, meta, testTaskID, 2)
		if err != nil {
			t.Fatal(err)
		}
		changes, err := m.ListTreeChanges(ctx, testTaskID, meta, base.TreeOID, head.TreeOID)
		if err != nil || len(changes) != 3 {
			t.Fatalf("changes=%+v err=%v", changes, err)
		}
		byPath := map[string]Change{}
		for _, c := range changes {
			byPath[c.Path] = c
		}
		if byPath["kept.txt"].Status != "modified" || byPath["kept.txt"].Additions != 1 || byPath["kept.txt"].Deletions != 2 ||
			byPath["made-by-sed.txt"].Status != "added" || byPath["gone.txt"].Status != "deleted" {
			t.Fatalf("byPath=%+v", byPath)
		}
		oid := strings.Repeat("a", 40)
		if _, err := m.ListTreeChanges(ctx, "01ARZ3NDEKTSV4RRFFQ69G5FAW", meta, oid, oid); !errors.Is(err, ErrCheckpointUnavailable) {
			t.Fatalf("err=%v want ErrCheckpointUnavailable", err)
		}

		counts := parseNumstat("3\t1\ta.go\n-\t-\tlogo.png\n\nbad line\n")
		if len(counts) != 2 || counts["a.go"].Additions != 3 || counts["a.go"].Deletions != 1 || !counts["logo.png"].Binary {
			t.Fatalf("numstat=%+v", counts)
		}
	})
}

func TestListLiveFilesAndRanking(t *testing.T) {
	requireGit(t)
	ctx := context.Background()
	m := NewManager(t.TempDir())
	_ = m.EnsureEmptyHooks()

	src := t.TempDir()
	initRepo(t, src)
	commitFile(t, src, "internal/api/server.go", "package api\n")
	commitFile(t, src, "docs/guide.md", "# guide\n")
	writeTestFile(t, src, ".gitignore", "secret.txt\n")
	writeTestFile(t, src, "secret.txt", "hidden\n")
	writeTestFile(t, src, "internal/notes.md", "notes\n")

	if files, trunc, err := m.ListLiveFiles(ctx, SharedMetadata(src), "SERVER", 10); err != nil || trunc || len(files) != 1 || files[0] != "internal/api/server.go" {
		t.Fatalf("SERVER=%v trunc=%v err=%v", files, trunc, err)
	}
	if files, _, err := m.ListLiveFiles(ctx, SharedMetadata(src), ".md", 10); err != nil || strings.Join(files, ",") != "docs/guide.md,internal/notes.md" {
		t.Fatalf(".md=%v err=%v", files, err)
	}
	if files, _, err := m.ListLiveFiles(ctx, SharedMetadata(src), "secret", 10); err != nil || len(files) != 0 {
		t.Fatalf("ignored=%v err=%v", files, err)
	}
	scoped := SharedMetadata(src)
	scoped.Cwd, scoped.Scope = filepath.Join(src, "docs"), "docs"
	if files, _, err := m.ListLiveFiles(ctx, scoped, ".md", 10); err != nil || len(files) != 1 || files[0] != "guide.md" {
		t.Fatalf("scoped=%v err=%v", files, err)
	}

	for _, bad := range []struct {
		meta  Metadata
		query string
	}{
		{SharedMetadata(t.TempDir()), "x"},
		{Metadata{Root: "", Cwd: src, Scope: "."}, "x"},
		{SharedMetadata(src), ""},
		{SharedMetadata(src), "a\nb"},
	} {
		if _, _, err := m.ListLiveFiles(ctx, bad.meta, bad.query, 10); err == nil {
			t.Errorf("expected error for %+v %q", bad.meta, bad.query)
		}
	}

	files := []string{"cmd/maintenance/main.go", "docs/domain.md", "main.go", "src/main.go", "website/index.html"}
	if got, trunc, err := rankFileMatches(files, "main", 10); err != nil || trunc || strings.Join(got, ",") != "main.go,src/main.go,cmd/maintenance/main.go,docs/domain.md" {
		t.Fatalf("rank=%v trunc=%v err=%v", got, trunc, err)
	}
	if got, _, err := rankFileMatches([]string{"x/src/main.go", "src/main.go"}, "src/", 10); err != nil || got[0] != "src/main.go" {
		t.Fatalf("prefix=%v err=%v", got, err)
	}
	if got, _, err := rankFileMatches([]string{"b/x.go", "a/x.go"}, "x.go", 10); err != nil || got[0] != "a/x.go" {
		t.Fatalf("tie=%v err=%v", got, err)
	}
	if got, trunc, err := rankFileMatches(files, "main", 2); err != nil || !trunc || len(got) != 2 {
		t.Fatalf("limit=%v trunc=%v err=%v", got, trunc, err)
	}
	if _, _, err := rankFileMatches(files, "  ", 10); err == nil {
		t.Fatal("empty query accepted")
	}
}

func TestListBranchChanges(t *testing.T) {
	requireGit(t)
	ctx := context.Background()
	m := NewManager(t.TempDir())

	t.Run("committed binary and uncommitted without polluting live", func(t *testing.T) {
		src := t.TempDir()
		initRepo(t, src)
		commitFile(t, src, "base.txt", "base\n")
		gitCmd(t, src, "branch", "-m", "main")
		gitCmd(t, src, "checkout", "-q", "-b", "feature")
		commitFile(t, src, "feature.txt", "feature\n")
		commitFile(t, src, "image.bin", "\x00\x01binary\n")
		gitCmd(t, src, "branch", "--set-upstream-to=main", "feature")
		writeTestFile(t, src, "base.txt", "edited\n")
		writeTestFile(t, src, "untracked.txt", "new\n")

		meta := SharedMetadata(src)
		live, err := m.ListLiveChanges(ctx, meta)
		if err != nil {
			t.Fatal(err)
		}
		ls := statusByPath(live)
		if ls["base.txt"] != "modified" || ls["untracked.txt"] != "added" || ls["feature.txt"] != "" {
			t.Fatalf("live=%v", ls)
		}
		branch, err := m.ListBranchChanges(ctx, meta)
		if err != nil {
			t.Fatal(err)
		}
		bs := statusByPath(branch)
		if bs["feature.txt"] != "added" || bs["base.txt"] != "modified" || bs["untracked.txt"] != "added" {
			t.Fatalf("branch=%v", bs)
		}
		for _, c := range branch {
			if c.Path == "image.bin" && (!c.Binary || c.Additions != 0 || c.Deletions != 0) {
				t.Fatalf("binary=%+v", c)
			}
			if c.Path == "base.txt" && (c.Additions != 1 || c.Deletions != 1) {
				t.Fatalf("base.txt=%+v", c)
			}
		}
	})

	t.Run("fallbacks match live when on base or no base or orphan base", func(t *testing.T) {
		for _, tc := range []struct {
			name  string
			build func(*testing.T) string
		}{
			{"on base branch", func(t *testing.T) string {
				src := pushedCheckout(t)
				writeTestFile(t, src, "tracked.txt", "two\n")
				writeTestFile(t, src, "untracked.txt", "new\n")
				return src
			}},
			{"no base", func(t *testing.T) string {
				src := t.TempDir()
				initRepo(t, src)
				commitFile(t, src, "tracked.txt", "one\n")
				writeTestFile(t, src, "tracked.txt", "two\n")
				return src
			}},
			{"unrelated orphan base", func(t *testing.T) string {
				src := t.TempDir()
				initRepo(t, src)
				commitFile(t, src, "tracked.txt", "one\n")
				gitCmd(t, src, "branch", "-m", "main")
				gitCmd(t, src, "checkout", "-q", "--orphan", "unrelated")
				commitFile(t, src, "other.txt", "other\n")
				gitCmd(t, src, "checkout", "-q", "main")
				commitFile(t, src, "committed.txt", "work\n")
				gitCmd(t, src, "branch", "--set-upstream-to=unrelated", "main")
				return src
			}},
		} {
			t.Run(tc.name, func(t *testing.T) {
				meta := SharedMetadata(tc.build(t))
				live, err := m.ListLiveChanges(ctx, meta)
				if err != nil {
					t.Fatal(err)
				}
				branch, err := m.ListBranchChanges(ctx, meta)
				if err != nil {
					t.Fatal(err)
				}
				if !reflect.DeepEqual(live, branch) {
					t.Fatalf("branch=%+v live=%+v", branch, live)
				}
			})
		}
	})

	t.Run("merge-base remote defaults local base commits and own remote upstream", func(t *testing.T) {
		// Merge-base excludes later commits on base.
		src := t.TempDir()
		initRepo(t, src)
		commitFile(t, src, "shared.txt", "base\n")
		gitCmd(t, src, "branch", "-m", "main")
		gitCmd(t, src, "checkout", "-q", "-b", "feature")
		commitFile(t, src, "feature.txt", "feature\n")
		gitCmd(t, src, "branch", "--set-upstream-to=main", "feature")
		gitCmd(t, src, "checkout", "-q", "main")
		commitFile(t, src, "base-only.txt", "later\n")
		gitCmd(t, src, "checkout", "-q", "feature")
		ch, err := m.ListBranchChanges(ctx, SharedMetadata(src))
		if err != nil || statusByPath(ch)["feature.txt"] != "added" || statusByPath(ch)["base-only.txt"] != "" {
			t.Fatalf("merge-base=%+v err=%v", ch, err)
		}

		// Local commits on base + own remote upstream + symbolic/direct/detached origin/HEAD.
		baseRepo := pushedCheckout(t)
		commitFile(t, baseRepo, "local.txt", "unpushed\n")
		if ch, err := m.ListBranchChanges(ctx, SharedMetadata(baseRepo)); err != nil || statusByPath(ch)["local.txt"] != "added" {
			t.Fatalf("local commit on base=%+v err=%v", ch, err)
		}

		for _, prep := range []func(string){
			func(s string) { gitCmd(t, s, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main") },
			func(s string) { gitCmd(t, s, "update-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main") },
			func(s string) {
				gitCmd(t, s, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
				gitCmd(t, s, "checkout", "-q", "--detach")
			},
			func(s string) {
				gitCmd(t, s, "push", "-q", "-u", "origin", "feature")
				commitFile(t, s, "second.txt", "second\n")
				gitCmd(t, s, "push", "-q", "origin", "feature")
			},
		} {
			s := pushedCheckout(t)
			gitCmd(t, s, "checkout", "-q", "-b", "feature")
			commitFile(t, s, "feature.txt", "feature\n")
			prep(s)
			if ch, err := m.ListBranchChanges(ctx, SharedMetadata(s)); err != nil || statusByPath(ch)["feature.txt"] != "added" {
				t.Fatalf("remote default=%+v err=%v", ch, err)
			}
		}
	})

	t.Run("worktree BaseOID and malformed BaseOID fallback", func(t *testing.T) {
		src := pushedCheckout(t)
		commitFile(t, src, "b.txt", "b\n")
		baseOID := gitOut(t, src, "rev-parse", "HEAD")

		wt := filepath.Join(t.TempDir(), "wt")
		gitCmd(t, src, "worktree", "add", "-q", "-b", "round", wt, baseOID)
		commitFile(t, wt, "c.txt", "c\n")

		meta := Metadata{Mode: ResolvedWorktree, Root: wt, Cwd: wt, Scope: ".", BaseOID: baseOID}
		ch, err := m.ListBranchChanges(ctx, meta)
		if err != nil || statusByPath(ch)["c.txt"] != "added" || statusByPath(ch)["b.txt"] != "" {
			t.Fatalf("baseOID changes=%+v err=%v", ch, err)
		}
		meta.BaseOID = ""
		want, err := m.ListBranchChanges(ctx, meta)
		if err != nil || statusByPath(want)["b.txt"] != "added" || statusByPath(want)["c.txt"] != "added" {
			t.Fatalf("empty BaseOID=%+v err=%v", want, err)
		}
		for _, bad := range []string{"--upload-pack=x", "HEAD", "main", "not-an-oid", strings.Repeat("0", 40)} {
			meta.BaseOID = bad
			if got, err := m.ListBranchChanges(ctx, meta); err != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("bad BaseOID %q: got=%+v want=%+v err=%v", bad, got, want, err)
			}
		}
	})
}
