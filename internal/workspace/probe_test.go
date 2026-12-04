package workspace

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestProbeAndInspectGit(t *testing.T) {
	requireGit(t)
	ctx := context.Background()
	m := NewManager(t.TempDir())

	t.Run("Probe states", func(t *testing.T) {
		for _, tc := range []struct {
			name    string
			build   func(*testing.T) string
			want    func(*testing.T, ProbeResult)
			wantErr bool
		}{
			{"non-git", func(t *testing.T) string { return t.TempDir() }, func(t *testing.T, r ProbeResult) {
				if r.IsGit || r.CanWorktree || r.RecommendedMode != string(ResolvedShared) {
					t.Fatalf("%+v", r)
				}
			}, false},
			{"clean root", func(t *testing.T) string {
				d := t.TempDir()
				initRepo(t, d)
				commitFile(t, d, "README", "hi\n")
				return d
			}, func(t *testing.T, r ProbeResult) {
				if !r.IsGit || r.IsBare || !r.HasHead || r.Dirty || !r.CanWorktree || r.RecommendedMode != string(ResolvedWorktree) || r.Scope != "." || r.HeadOID == "" {
					t.Fatalf("%+v", r)
				}
			}, false},
			{"clean nested", func(t *testing.T) string {
				d := t.TempDir()
				initRepo(t, d)
				commitFile(t, d, "pkg/api/a.go", "package api\n")
				return filepath.Join(d, "pkg", "api")
			}, func(t *testing.T, r ProbeResult) {
				if r.Scope != "pkg/api" || r.RecommendedMode != string(ResolvedWorktree) {
					t.Fatalf("%+v", r)
				}
			}, false},
			{"modified", func(t *testing.T) string {
				d := t.TempDir()
				initRepo(t, d)
				commitFile(t, d, "f.txt", "a\n")
				writeTestFile(t, d, "f.txt", "b\n")
				return d
			}, func(t *testing.T, r ProbeResult) {
				if !r.Dirty || !r.CanWorktree || r.RecommendedMode != string(ResolvedShared) {
					t.Fatalf("%+v", r)
				}
			}, false},
			{"untracked", func(t *testing.T) string {
				d := t.TempDir()
				initRepo(t, d)
				commitFile(t, d, "f.txt", "a\n")
				writeTestFile(t, d, "new.txt", "x\n")
				return d
			}, func(t *testing.T, r ProbeResult) {
				if !r.Dirty || r.RecommendedMode != string(ResolvedShared) {
					t.Fatalf("%+v", r)
				}
			}, false},
			{"unborn", func(t *testing.T) string {
				d := t.TempDir()
				initRepo(t, d)
				return d
			}, func(t *testing.T, r ProbeResult) {
				if r.HasHead || r.CanWorktree || r.RecommendedMode != string(ResolvedShared) {
					t.Fatalf("%+v", r)
				}
			}, false},
			{"bare", func(t *testing.T) string {
				d := t.TempDir()
				gitCmd(t, d, "init", "--bare")
				return d
			}, func(t *testing.T, r ProbeResult) {
				if !r.IsBare || r.CanWorktree {
					t.Fatalf("%+v", r)
				}
			}, false},
			{"missing cwd", func(t *testing.T) string { return filepath.Join(t.TempDir(), "nope") }, nil, true},
		} {
			t.Run(tc.name, func(t *testing.T) {
				res, err := m.Probe(ctx, tc.build(t))
				if tc.wantErr {
					if err == nil || strings.Contains(err.Error(), "PATH=") {
						t.Fatalf("err=%v", err)
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				tc.want(t, res)
			})
		}
	})

	t.Run("InspectGit", func(t *testing.T) {
		checkout := func(branch string) string {
			d := filepath.Join(t.TempDir(), "app")
			_ = os.MkdirAll(d, 0o755)
			initRepo(t, d)
			commitFile(t, d, "README", "hi\n")
			gitCmd(t, d, "branch", "-M", branch)
			return d
		}

		d := checkout("main")
		gitCmd(t, d, "remote", "add", "origin", "https://github.com/owner/app.git")
		f, err := m.InspectGit(ctx, d)
		if err != nil || !f.IsGit || f.Repo != "github.com/owner/app" || f.Branch != "main" || f.Detached || len(f.HeadOID) != 40 || f.Dirty || f.Reason != "" || f.DefaultBranch != "" || f.Upstream != "" {
			t.Fatalf("clean=%+v err=%v", f, err)
		}

		writeTestFile(t, d, "untracked.txt", "new\n")
		if f, _ := m.InspectGit(ctx, d); !f.Dirty {
			t.Fatalf("expected dirty: %+v", f)
		}

		for _, remote := range []string{"https://x-access-token:ghp_example@github.com/owner/app.git", "git@github.com:owner/app.git"} {
			rdir := checkout("main")
			gitCmd(t, rdir, "remote", "add", "origin", remote)
			if f, _ := m.InspectGit(ctx, rdir); f.Repo != "github.com/owner/app" || strings.Contains(f.Repo, "ghp_") {
				t.Fatalf("remote %s -> %+v", remote, f)
			}
		}

		gitCmd(t, d, "update-ref", "refs/remotes/origin/main", "HEAD")
		gitCmd(t, d, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
		gitCmd(t, d, "branch", "--set-upstream-to=origin/main", "main")
		if f, _ := m.InspectGit(ctx, d); f.DefaultBranch != "main" || f.Upstream != "origin/main" {
			t.Fatalf("tracking=%+v", f)
		}

		gitCmd(t, d, "checkout", "--detach", "HEAD")
		if f, _ := m.InspectGit(ctx, d); !f.Detached || f.Branch != "" || f.HeadOID == "" {
			t.Fatalf("detached=%+v", f)
		}

		if f, err := m.InspectGit(ctx, t.TempDir()); err != nil || f.IsGit || !strings.Contains(f.Reason, "not a git repository") || f.Repo != "" || f.Branch != "" {
			t.Fatalf("non-git=%+v err=%v", f, err)
		}
	})
}
