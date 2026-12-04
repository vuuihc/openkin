package node

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/github"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/workspace"
)

func publishing(t *testing.T, r *Responder, out github.PublishOutcome, err error) *[]github.PublishRequest {
	t.Helper()
	asked := &[]github.PublishRequest{}
	r.Publish = func(_ context.Context, git *workspace.Manager, req github.PublishRequest) (github.PublishOutcome, error) {
		if git == nil {
			t.Error("missing workspace manager")
		}
		*asked = append(*asked, req)
		return out, err
	}
	return asked
}

func TestPRPublishSuccessAndRefusals(t *testing.T) {
	root := t.TempDir()
	repo := gitRepo(t, filepath.Join(root, "checkout"))
	outside := gitRepo(t, filepath.Join(t.TempDir(), "elsewhere"))
	r, conn := repoOn(t, root)

	// Happy path.
	asked := publishing(t, r, github.PublishOutcome{
		Dir: repo, Repo: github.Repo{Owner: "owner", Name: "app"},
		Branch: "kin/task/t1/g1", HeadOID: "abc123", Pushed: true,
		Number: 7, URL: "https://github.com/owner/app/pull/7",
	}, nil)
	found := putInto[worker.PRPublishResult](t, r, conn, worker.QueryPRPublish, worker.PRPublishParams{Path: repo, Title: "Add it", Body: "Body."})
	if len(*asked) != 1 || (*asked)[0].Title != "Add it" || (*asked)[0].Body != "Body." || (*asked)[0].Dir != repo ||
		found.Repo != "github.com/owner/app" || found.Number != 7 || found.Blocked != "" {
		t.Fatalf("publish = %+v asked = %+v", found, *asked)
	}

	// Blocked publish returns as answer payload.
	publishing(t, r, github.PublishOutcome{
		Dir: repo, Repo: github.Repo{Owner: "owner", Name: "app"}, Branch: "main",
		Blocked: github.PublishBlockedDefault, Reason: "this checkout is on main, which is this repository's default branch",
	}, nil)
	blocked := putInto[worker.PRPublishResult](t, r, conn, worker.QueryPRPublish, worker.PRPublishParams{Path: repo, Title: "t", Body: "b"})
	if blocked.Blocked != github.PublishBlockedDefault || !strings.Contains(blocked.Reason, "default branch") || blocked.Number != 0 || blocked.URL != "" {
		t.Fatalf("blocked = %+v", blocked)
	}

	// Query-level refusals never call Publish unless Publish itself errors.
	noCalls := publishing(t, r, github.PublishOutcome{Pushed: true, Number: 7}, nil)
	for _, tc := range []struct {
		name   string
		params worker.PRPublishParams
		want   string
	}{
		{"outside roots", worker.PRPublishParams{Path: outside, Title: "t", Body: "b"}, "not a directory this machine works in"},
		{"newline title", worker.PRPublishParams{Path: repo, Title: "two\nlines", Body: "b"}, ""},
		{"blank title", worker.PRPublishParams{Path: repo, Title: "  ", Body: "b"}, ""},
		{"oversized body", worker.PRPublishParams{Path: repo, Title: "t", Body: strings.Repeat("x", worker.MaxPRBody+1)}, ""},
	} {
		reason := refusePut(t, r, conn, worker.QueryPRPublish, tc.params)
		if tc.want != "" && !strings.Contains(reason, tc.want) {
			t.Fatalf("%s = %q", tc.name, reason)
		}
	}
	if len(*noCalls) != 0 {
		t.Fatal("invalid publish reached Publish")
	}

	publishing(t, r, github.PublishOutcome{}, errors.New("git push: remote rejected the update"))
	if reason := refusePut(t, r, conn, worker.QueryPRPublish, worker.PRPublishParams{Path: repo, Title: "t", Body: "b"}); !strings.Contains(reason, "remote rejected the update") {
		t.Fatalf("push error = %q", reason)
	}
}

func TestGitBranchCreate(t *testing.T) {
	root := t.TempDir()
	repo := gitRepo(t, filepath.Join(root, "checkout"))
	outside := gitRepo(t, filepath.Join(t.TempDir(), "elsewhere"))
	r, conn := repoOn(t, root)

	created := putInto[worker.GitBranchCreateResult](t, r, conn, worker.QueryGitBranchCreate, worker.GitBranchCreateParams{
		Path: repo, Branch: "kin/task/t1/g1",
	})
	status, err := r.Workspace.ListBranches(context.Background(), repo)
	if err != nil || created.Current != "kin/task/t1/g1" || status.Current != "kin/task/t1/g1" {
		t.Fatalf("created=%+v status=%+v err=%v", created, status, err)
	}

	if reason := refusePut(t, r, conn, worker.QueryGitBranchCreate, worker.GitBranchCreateParams{Path: outside, Branch: "kin/task/t1/g1"}); !strings.Contains(reason, "not a directory this machine works in") {
		t.Fatalf("outside = %q", reason)
	}
	rNoGit, cNoGit := responderOn(t, root)
	if reason := refusePut(t, rNoGit, cNoGit, worker.QueryGitBranchCreate, worker.GitBranchCreateParams{Path: repo, Branch: "kin/task/t1/g1"}); !strings.Contains(reason, "no git") {
		t.Fatalf("no-git = %q", reason)
	}

	// Unreadable branch state after creation clears Current rather than guessing.
	r.CreateBranch = func(ctx context.Context, git *workspace.Manager, dir, branch string) error {
		if err := git.CreateBranch(ctx, dir, branch); err != nil {
			return err
		}
		return os.RemoveAll(filepath.Join(dir, ".git"))
	}
	unreadable := putInto[worker.GitBranchCreateResult](t, r, conn, worker.QueryGitBranchCreate, worker.GitBranchCreateParams{
		Path: repo, Branch: "kin/task/t1/g2",
	})
	if unreadable.Current != "" {
		t.Fatalf("current = %q, want empty", unreadable.Current)
	}
}
