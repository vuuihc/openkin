package node

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func dirTree(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	for _, dir := range []string{"b-kin", "a-notes", "b-kin/sub"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "README.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestResponderListDirs(t *testing.T) {
	root := dirTree(t)
	other := t.TempDir()
	outside := t.TempDir()
	if err := os.MkdirAll(filepath.Join(outside, "secret"), 0o755); err != nil {
		t.Fatal(err)
	}
	escape := filepath.Join(root, "escape")
	hasSymlinks := os.Symlink(outside, escape) == nil
	if hasSymlinks {
		if err := os.Symlink(filepath.Join(root, "b-kin"), filepath.Join(root, "link-in")); err != nil {
			t.Fatal(err)
		}
	}

	r, conn := responderOn(t, root)
	rootRes := putInto[worker.ListDirsResult](t, r, conn, worker.QueryListDirs, worker.ListDirsParams{Path: root})
	wantEntries := "a-notes,b-kin"
	if hasSymlinks {
		wantEntries = "a-notes,b-kin,link-in"
	}
	if strings.Join(rootRes.Entries, ",") != wantEntries || rootRes.Path != root || rootRes.Parent != "" || rootRes.Truncated || len(rootRes.Roots) != 1 {
		t.Fatalf("root listing = %+v (symlink escape excluded)", rootRes)
	}
	subRes := putInto[worker.ListDirsResult](t, r, conn, worker.QueryListDirs, worker.ListDirsParams{Path: filepath.Join(root, "b-kin")})
	if subRes.Parent != root || strings.Join(subRes.Entries, ",") != "sub" {
		t.Fatalf("sub listing = %+v", subRes)
	}
	if hasSymlinks {
		inLink := putInto[worker.ListDirsResult](t, r, conn, worker.QueryListDirs, worker.ListDirsParams{Path: filepath.Join(root, "link-in")})
		if strings.Join(inLink.Entries, ",") != "sub" {
			t.Fatalf("inside symlink = %+v", inLink)
		}
		if reason := refusePut(t, r, conn, worker.QueryListDirs, worker.ListDirsParams{Path: filepath.Join(escape, "secret")}); !strings.Contains(reason, "works in") {
			t.Fatalf("escaping symlink refusal = %q", reason)
		}
	}

	// Empty path returns declared roots; no roots returns empty.
	rMulti, cMulti := responderOn(t, root, other)
	multi := putInto[worker.ListDirsResult](t, rMulti, cMulti, worker.QueryListDirs, worker.ListDirsParams{})
	if len(multi.Roots) != 2 || multi.Roots[0] != root || multi.Roots[1] != other || len(multi.Entries) != 0 || multi.Path != "" {
		t.Fatalf("empty path = %+v", multi)
	}
	rNone, cNone := responderOn(t)
	none := putInto[worker.ListDirsResult](t, rNone, cNone, worker.QueryListDirs, worker.ListDirsParams{})
	if len(none.Roots) != 0 || len(none.Entries) != 0 {
		t.Fatalf("no roots = %+v", none)
	}
	_ = refusePut(t, rNone, cNone, worker.QueryListDirs, worker.ListDirsParams{Path: other})

	// Refusals: outside roots, traversals, files, nonexistent.
	for _, bad := range []string{outside, filepath.Join(root, ".."), "/", filepath.Join(root, "b-kin", "..", "..")} {
		if reason := refusePut(t, r, conn, worker.QueryListDirs, worker.ListDirsParams{Path: bad}); !strings.Contains(reason, "not a directory this machine works in") {
			t.Fatalf("refusal(%s) = %q", bad, reason)
		}
	}
	for _, nonDir := range []string{filepath.Join(root, "README.md"), filepath.Join(root, "gone")} {
		_ = refusePut(t, r, conn, worker.QueryListDirs, worker.ListDirsParams{Path: nonDir})
	}

	// Cap truncation.
	capped := t.TempDir()
	for i := 0; i < worker.MaxDirEntries+7; i++ {
		if err := os.Mkdir(filepath.Join(capped, fmt.Sprintf("d-%04d", i)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	rCap, cCap := responderOn(t, capped)
	capRes := putInto[worker.ListDirsResult](t, rCap, cCap, worker.QueryListDirs, worker.ListDirsParams{Path: capped})
	if len(capRes.Entries) != worker.MaxDirEntries || !capRes.Truncated {
		t.Fatalf("cap len=%d truncated=%v", len(capRes.Entries), capRes.Truncated)
	}
}

func TestResponderDispatchAsyncAndWarnings(t *testing.T) {
	root := dirTree(t)
	r, conn := responderOn(t, root)
	if reason := refusePut(t, r, conn, "fs.teleport", map[string]string{}); !strings.Contains(reason, "fs.teleport") {
		t.Fatalf("unknown method refusal = %q", reason)
	}

	// Slow filesystem walk does not block Handle on the read loop.
	release := make(chan struct{})
	orig := readDirs
	readDirs = func(path string) ([]string, bool, error) {
		<-release
		return orig(path)
	}
	t.Cleanup(func() { readDirs = orig })

	frame := mustFrame(t, "query", worker.Query{
		ID: "q-slow", Method: worker.QueryListDirs,
		Params: []byte(`{"path":` + strconv.Quote(root) + `}`),
	})
	done := make(chan error, 1)
	go func() { done <- r.Handle(context.Background(), frame) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Handle blocked on slow readDirs")
	}
	close(release)
	waitFor(t, "slow query answer", func() bool {
		for _, f := range framesOfKind(conn.sent(), "query.result") {
			if res := mustDecode[worker.QueryResult](t, f); res.ID == "q-slow" && res.Error == "" {
				return true
			}
		}
		return false
	})

	// Failed answer write triggers Warn naming the question ID.
	warned := make(chan string, 1)
	badConn := newTestConn("unreachable")
	badConn.sendErr = errors.New("socket gone")
	rWarn := &Responder{Roots: []string{root}, Warn: func(format string, args ...any) {
		select {
		case warned <- fmt.Sprintf(format, args...):
		default:
		}
	}}
	rWarn.SetSender(badConn.Send)
	_ = rWarn.Handle(context.Background(), mustFrame(t, "query", worker.Query{
		ID: "q-1", Method: worker.QueryListDirs, Params: []byte(`{"path":` + strconv.Quote(root) + `}`),
	}))
	select {
	case msg := <-warned:
		if !strings.Contains(msg, "q-1") {
			t.Fatalf("warning = %q", msg)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("missing send failure warning")
	}
}
