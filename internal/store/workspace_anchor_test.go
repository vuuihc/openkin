package store

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func seedAnchorDevice(t *testing.T, s *Store, id string, roots ...ReportedRoot) {
	t.Helper()
	ctx := context.Background()
	if err := s.RecordDeviceHello(ctx, id, Device{Label: id}, nil, 1000); err != nil {
		t.Fatal(err)
	}
	if len(roots) > 0 {
		if err := s.RecordDeviceWorkspaceRoots(ctx, id, roots, 1000); err != nil {
			t.Fatal(err)
		}
	}
}

func TestGitAnchorResolutionAndAmbiguity(t *testing.T) {
	ctx := context.Background()

	t.Run("multi-device resolution and segment boundaries", func(t *testing.T) {
		s := openTestStore(t)
		seedAnchorDevice(t, s, "laptop", ReportedRoot{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot})
		seedAnchorDevice(t, s, "studio", ReportedRoot{Path: "/srv/checkouts/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot})
		seedAnchorDevice(t, s, "nas")

		sub, _, ok, err := s.MatchDeviceRoot(ctx, "laptop", "/code/openkin/internal/task", 2000)
		if err != nil || !ok || sub.Kind != AnchorGitRemote || sub.RemoteURL != "github.com/vuuihc/openkin" || sub.RelativePath != "internal/task" {
			t.Fatalf("match = %+v, ok=%v, err=%v", sub, ok, err)
		}
		if got, ok, err := s.ResolveAnchorPath(ctx, sub, "laptop"); err != nil || !ok || got != "/code/openkin/internal/task" {
			t.Fatalf("laptop = (%q, %v, %v)", got, ok, err)
		}
		if got, ok, err := s.ResolveAnchorPath(ctx, sub, "studio"); err != nil || !ok || got != "/srv/checkouts/openkin/internal/task" {
			t.Fatalf("studio = (%q, %v, %v)", got, ok, err)
		}
		if _, ok, err := s.ResolveAnchorPath(ctx, sub, "nas"); err != nil || ok {
			t.Fatalf("nas resolved unknown anchor: ok=%v err=%v", ok, err)
		}
		if devices, err := s.DevicesWithAnchor(ctx, sub); err != nil || strings.Join(devices, ",") != "laptop,studio" {
			t.Fatalf("devices = %v, err=%v", devices, err)
		}

		// Segment boundary: "sub" matches "sub/dir", not "subway".
		seedAnchorDevice(t, s, "seg", ReportedRoot{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: "sub"})
		if other, err := s.EnsureGitAnchor(ctx, "github.com/vuuihc/openkin", "subway", 1100); err != nil {
			t.Fatal(err)
		} else if _, ok, err := s.ResolveAnchorPath(ctx, other, "seg"); err != nil || ok {
			t.Fatalf("sibling matched prefix: ok=%v err=%v", ok, err)
		}
		if inside, err := s.EnsureGitAnchor(ctx, "github.com/vuuihc/openkin", "sub/dir", 1100); err != nil {
			t.Fatal(err)
		} else if got, ok, err := s.ResolveAnchorPath(ctx, inside, "seg"); err != nil || !ok || got != "/code/openkin/sub/dir" {
			t.Fatalf("descendant = (%q, %v, %v)", got, ok, err)
		}
	})

	t.Run("multiple checkouts stay ambiguous while duplicate same path resolves", func(t *testing.T) {
		s := openTestStore(t)
		seedAnchorDevice(t, s, "studio", ReportedRoot{Path: "/srv/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot})
		seedAnchorDevice(t, s, "laptop",
			ReportedRoot{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot},
			ReportedRoot{Path: "/code/openkin-worktree", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot},
			ReportedRoot{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot},
		)
		seedAnchorDevice(t, s, "dup",
			ReportedRoot{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot},
			ReportedRoot{Path: "/code/openkin/", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot},
		)

		anchor, err := s.EnsureGitAnchor(ctx, "github.com/vuuihc/openkin", "internal/task", 1000)
		if err != nil {
			t.Fatal(err)
		}
		if got, ok, err := s.ResolveAnchorPath(ctx, anchor, "laptop"); err != nil || ok {
			t.Fatalf("ambiguous laptop resolved %q ok=%v err=%v", got, ok, err)
		}
		if roots, err := s.ListDeviceWorkspaceRoots(ctx, "laptop"); err != nil || len(roots) != 0 {
			t.Fatalf("ambiguous roots persisted: %+v, err=%v", roots, err)
		}
		if got, ok, err := s.ResolveAnchorPath(ctx, anchor, "studio"); err != nil || !ok || got != "/srv/openkin/internal/task" {
			t.Fatalf("studio = (%q, %v, %v)", got, ok, err)
		}
		if got, ok, err := s.ResolveAnchorPath(ctx, anchor, "dup"); err != nil || !ok || got != "/code/openkin/internal/task" {
			t.Fatalf("dup = (%q, %v, %v)", got, ok, err)
		}
		if devices, err := s.DevicesWithAnchor(ctx, anchor); err != nil || strings.Join(devices, ",") != "dup,studio" {
			t.Fatalf("devices = %v, err=%v", devices, err)
		}
	})
}

func TestDevicePathAnchorLifecycleAndSnapshot(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedAnchorDevice(t, s, "laptop",
		ReportedRoot{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot},
		ReportedRoot{Path: "/code/scratch"},
	)
	seedAnchorDevice(t, s, "studio")

	a1, err := s.EnsureDeviceAnchor(ctx, "laptop", "/code/scratch", 1000)
	if err != nil || a1.Kind != AnchorDevicePath {
		t.Fatalf("EnsureDeviceAnchor = %+v, err=%v", a1, err)
	}
	a2, err := s.EnsureDeviceAnchor(ctx, "laptop", "/code/scratch", 1500)
	if err != nil || a2.ID != a1.ID {
		t.Fatalf("idempotency failed: %s vs %s, err=%v", a1.ID, a2.ID, err)
	}
	if got, ok, err := s.ResolveAnchorPath(ctx, a1, "laptop"); err != nil || !ok || got != "/code/scratch" {
		t.Fatalf("laptop = (%q, %v, %v)", got, ok, err)
	}
	if _, ok, err := s.ResolveAnchorPath(ctx, a1, "studio"); err != nil || ok {
		t.Fatalf("studio resolved foreign device path: ok=%v err=%v", ok, err)
	}

	// Repeat hello preserves device anchor identity; dropping root removes it while keeping git anchor.
	if err := s.RecordDeviceWorkspaceRoots(ctx, "laptop", []ReportedRoot{{Path: "/code/scratch"}}, 2000); err != nil {
		t.Fatal(err)
	}
	if again, _, ok, err := s.MatchDeviceRoot(ctx, "laptop", "/code/scratch", 2000); err != nil || !ok || again.ID != a1.ID {
		t.Fatalf("repeat hello = %+v, ok=%v, err=%v", again, ok, err)
	}
	if err := s.RecordDeviceWorkspaceRoots(ctx, "laptop", []ReportedRoot{
		{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot},
	}, 3000); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetWorkspaceAnchor(ctx, a1.ID); !errors.Is(err, ErrAnchorNotFound) {
		t.Fatalf("dropped root anchor survived: %v", err)
	}
	gitAnchor, err := s.EnsureGitAnchor(ctx, "github.com/vuuihc/openkin", AnchorRepoRoot, 3100)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok, err := s.ResolveAnchorPath(ctx, gitAnchor, "laptop"); err != nil || !ok {
		t.Fatalf("git anchor stopped resolving: ok=%v err=%v", ok, err)
	}
}

func TestAnchorValidationNormalizationAndTaskBinding(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedAnchorDevice(t, s, "laptop")

	// Normalization & idempotency.
	first, err := s.EnsureGitAnchor(ctx, "github.com/vuuihc/openkin", "./internal/task/", 1000)
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.EnsureGitAnchor(ctx, "github.com/vuuihc/openkin", "internal/task", 2000)
	if err != nil || first.ID != second.ID || second.RelativePath != "internal/task" {
		t.Fatalf("normalized anchor = %+v vs %+v, err=%v", first, second, err)
	}
	if root, err := s.EnsureGitAnchor(ctx, "github.com/vuuihc/openkin", "", 2000); err != nil || root.RelativePath != AnchorRepoRoot {
		t.Fatalf("root anchor = %+v, err=%v", root, err)
	}

	// Task row carries anchor and device.
	seedTask(t, s, "task-1", func(tk *Task) {
		tk.Cwd, tk.Status, tk.CreatedAt = "/code/openkin/internal/task", "queued", 1000
		tk.ExecutingDeviceID, tk.WorkspaceAnchorID = "laptop", first.ID
	})
	if got, err := s.GetTask(ctx, "task-1"); err != nil || got.WorkspaceAnchorID != first.ID || got.ExecutingDeviceID != "laptop" {
		t.Fatalf("task = %+v, err=%v", got, err)
	}

	// Reject non-canonical remotes and escaping relative paths.
	for _, remote := range []string{
		"https://x-access-token:ghp_secret@github.com/vuuihc/openkin",
		"git@github.com:vuuihc/openkin.git",
		"ssh://git@github.com:22/vuuihc/openkin",
		"github.com/vuuihc/openkin/",
	} {
		if _, err := s.EnsureGitAnchor(ctx, remote, AnchorRepoRoot, 1000); err == nil {
			t.Fatalf("accepted non-canonical remote %q", remote)
		}
	}
	if err := s.RecordDeviceWorkspaceRoots(ctx, "laptop", []ReportedRoot{
		{Path: "/code/openkin", RemoteURL: "https://token@github.com/vuuihc/openkin"},
	}, 1000); err == nil {
		t.Fatal("accepted credential remote")
	}
	for _, rel := range []string{"..", "../elsewhere", "sub/../../out", `..\out`, "./../out"} {
		if err := s.RecordDeviceWorkspaceRoots(ctx, "laptop", []ReportedRoot{
			{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: rel},
		}, 1000); err == nil {
			t.Fatalf("accepted escaping relative path %q", rel)
		}
	}
	if _, err := s.EnsureGitAnchor(ctx, "github.com/vuuihc/openkin", "../out", 3000); err == nil {
		t.Fatal("accepted escaping EnsureGitAnchor")
	}

	// Clean paths resolve as expected; outside paths do not match.
	if err := s.RecordDeviceWorkspaceRoots(ctx, "laptop", []ReportedRoot{
		{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: "internal/.."},
	}, 1000); err != nil {
		t.Fatal(err)
	}
	if a, _, ok, err := s.MatchDeviceRoot(ctx, "laptop", "/code/openkin", 2000); err != nil || !ok || a.RelativePath != AnchorRepoRoot {
		t.Fatalf("clean root = %+v, ok=%v, err=%v", a, ok, err)
	}
	if err := s.RecordDeviceWorkspaceRoots(ctx, "laptop", []ReportedRoot{
		{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: "./internal/./task"},
	}, 1000); err != nil {
		t.Fatal(err)
	}
	if a, checkout, ok, err := s.MatchDeviceRoot(ctx, "laptop", "/code/openkin/internal/../internal/task", 2000); err != nil || !ok || a.RelativePath != "internal/task" || checkout != "/code/openkin" {
		t.Fatalf("long clean path = %+v checkout=%q ok=%v err=%v", a, checkout, ok, err)
	}
	if _, _, ok, err := s.MatchDeviceRoot(ctx, "laptop", "/code/openkin/../elsewhere", 2000); err != nil || ok {
		t.Fatalf("escaped typed cwd matched: ok=%v err=%v", ok, err)
	}

	// Uncleanable DB row fails closed.
	if err := s.RecordDeviceWorkspaceRoots(ctx, "laptop", []ReportedRoot{
		{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: AnchorRepoRoot},
	}, 1000); err != nil {
		t.Fatal(err)
	}
	anchor, err := s.EnsureGitAnchor(ctx, "github.com/vuuihc/openkin", AnchorRepoRoot, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE workspace_anchors SET relative_path = '../../etc' WHERE id = ?`, anchor.ID); err != nil {
		t.Fatal(err)
	}
	anchor.RelativePath = "../../etc"
	if got, ok, err := s.ResolveAnchorPath(ctx, anchor, "laptop"); ok || err == nil || !strings.Contains(err.Error(), "leaves its checkout") {
		t.Fatalf("uncleanable row = (%q, %v, %v)", got, ok, err)
	}
}

func TestTheWireNeverAcceptsWhatTheStoreRefuses(t *testing.T) {
	for _, tc := range []struct{ remote, relative string }{
		{remote: "github.com/vuuihc/openkin"},
		{remote: "gitlab.com/group/sub/repo", relative: "internal/task"},
		{relative: "plain/dir"},
		{remote: "github.com/vuuihc/openkin", relative: "."},
		{remote: "github.com/vuuihc/openkin", relative: "./internal/./task"},
		{remote: "github.com/vuuihc/openkin", relative: `internal\task`},
		{remote: "github.com/vuuihc/openkin", relative: "internal/.."},
		{remote: "github.com/vuuihc/openkin?token=ghp_secret"},
		{remote: "github.com/vuuihc/openkin#main"},
		{remote: "https://github.com/vuuihc/openkin"},
		{remote: "git@github.com:vuuihc/openkin.git"},
		{remote: "/srv/repo"},
		{remote: "github.com/vuuihc/openkin/"},
		{remote: `github.com\vuuihc\openkin`},
		{remote: "github.com/vuuihc/openkin", relative: ".."},
		{remote: "github.com/vuuihc/openkin", relative: `..\etc`},
		{remote: "github.com/vuuihc/openkin", relative: "sub/../../out"},
	} {
		root := worker.WorkspaceRoot{Path: "/code/openkin", RemoteURL: tc.remote, RelativePath: tc.relative}
		if root.Validate() != nil {
			continue
		}
		if tc.remote != "" {
			if err := validateCanonicalRemote(tc.remote); err != nil {
				t.Errorf("wire accepted remote %q rejected by store: %v", tc.remote, err)
			}
		}
		if _, err := cleanAnchorRel(tc.relative); err != nil {
			t.Errorf("wire accepted relative %q rejected by store: %v", tc.relative, err)
		}
	}
}
