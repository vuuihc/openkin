package workspace

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCanonicalRemote(t *testing.T) {
	const want = "github.com/vuuihc/openkin"
	for _, tc := range []struct {
		name, raw, want string
		wantErr         bool
	}{
		{"scp-like", "git@github.com:vuuihc/openkin.git", want, false},
		{"https", "https://github.com/vuuihc/openkin", want, false},
		{"https slash", "https://github.com/vuuihc/openkin.git/\n", want, false},
		{"ssh default port", "ssh://git@github.com:22/vuuihc/openkin.git", want, false},
		{"host case", "https://GitHub.COM/vuuihc/openkin", want, false},
		{"git proto", "git://github.com/vuuihc/openkin.git", want, false},
		{"path case kept", "https://github.com/Vuuihc/OpenKin.git", "github.com/Vuuihc/OpenKin", false},
		{"nested group", "https://gitlab.example.test/group/sub/repo.git", "gitlab.example.test/group/sub/repo", false},
		{"custom port", "ssh://git@example.test:2222/team/repo.git", "example.test:2222/team/repo", false},
		{"cred userpass", "https://x-access-token:ghp_secretvalue@github.com/vuuihc/openkin.git", want, false},
		{"cred user", "https://ghp_secretvalue@github.com/vuuihc/openkin.git", want, false},
		{"ssh user", "ssh://git@github.com/vuuihc/openkin.git", want, false},
		{"empty", "   ", "", true},
		{"local path", "/srv/repo", "", true},
		{"windows path", `C:/Users/me/repo`, "", true},
		{"host only", "https://github.com", "", true},
		{"scp host only", "git@github.com:", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := CanonicalRemote(tc.raw)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got %q", got)
				}
				return
			}
			if err != nil || got != tc.want || strings.Contains(got, "ghp_secretvalue") || strings.Contains(got, "@") {
				t.Fatalf("got=%q err=%v want=%q", got, err, tc.want)
			}
		})
	}
}

func TestDeriveAnchor(t *testing.T) {
	requireGit(t)
	ctx := context.Background()
	r := NewAnchorResolver()

	repo := t.TempDir()
	initRepo(t, repo)
	gitCmd(t, repo, "remote", "add", "origin", "git@github.com:vuuihc/openkin.git")
	sub := filepath.Join(repo, "internal", "task")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct{ name, dir, wantRel string }{
		{"root", repo, AnchorRepoRoot},
		{"subdir", sub, "internal/task"},
	} {
		anchor, root, err := r.DeriveAnchor(ctx, tc.dir)
		if err != nil || anchor.Kind != AnchorGitRemote || anchor.RemoteURL != "github.com/vuuihc/openkin" ||
			anchor.RelativePath != tc.wantRel || !samePath(t, root, repo) {
			t.Fatalf("%s: anchor=%+v root=%q err=%v", tc.name, anchor, root, err)
		}
	}

	plain := filepath.Join(t.TempDir(), "scratch")
	if err := os.MkdirAll(plain, 0o755); err != nil {
		t.Fatal(err)
	}
	if a, root, err := r.DeriveAnchor(ctx, plain); err != nil || a.Portable() || a.Kind != AnchorDevicePath || root != "" {
		t.Fatalf("plain: anchor=%+v root=%q err=%v", a, root, err)
	}

	noOrigin := t.TempDir()
	initRepo(t, noOrigin)
	if a, root, err := r.DeriveAnchor(ctx, noOrigin); err != nil || a.Portable() || !samePath(t, root, noOrigin) {
		t.Fatalf("noOrigin: anchor=%+v root=%q err=%v", a, root, err)
	}

	if _, _, err := r.DeriveAnchor(ctx, filepath.Join(t.TempDir(), "gone")); err == nil {
		t.Fatal("expected error for missing directory")
	}
}
