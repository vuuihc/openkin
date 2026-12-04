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
)

func observing(r *Responder, res github.LookupResult, err error) *[]string {
	asked := &[]string{}
	r.Observe = func(_ context.Context, repo github.Repo, branch string) (github.LookupResult, error) {
		*asked = append(*asked, repo.Canonical()+" "+branch)
		return res, err
	}
	return asked
}

func TestObservePRResultsAndReviews(t *testing.T) {
	root := t.TempDir()
	repo := gitRepo(t, filepath.Join(root, "repo"))
	gitCmdIn(t, repo, "remote", "add", "origin", "https://github.com/owner/app.git")
	r, conn := repoOn(t, root)

	num := 42
	reviews := `[{"author":"alice","state":"APPROVED","body":"Looks good"}]`
	asked := observing(r, github.LookupResult{
		Source: github.SourceGH,
		PR: &github.PullRequest{
			Number: &num, URL: "https://github.com/owner/app/pull/42", Title: "Add the thing",
			State: "open", BaseBranch: "main", HeadOID: "abc123",
			CI: github.CIStatus{State: "success", Total: 2, Passed: 2}, Reviews: reviews, ReviewsRead: true,
		},
	}, nil)
	found := putInto[worker.PRObserveResult](t, r, conn, worker.QueryPRObserve, worker.PRObserveParams{Path: repo})
	if !found.Observed || found.Repo != "github.com/owner/app" || found.Branch != "main" ||
		len(*asked) != 1 || (*asked)[0] != "github.com/owner/app main" ||
		found.Number != 42 || found.Title != "Add the thing" || found.State != "open" ||
		found.Source != "gh" || found.CIState != "success" || !strings.Contains(found.CISummary, `"passed":2`) ||
		found.Reviews != reviews {
		t.Fatalf("found = %+v asked = %v", found, *asked)
	}

	// Branch without PR is still a valid observation.
	observing(r, github.LookupResult{Source: github.SourceAnonymous}, nil)
	noPR := putInto[worker.PRObserveResult](t, r, conn, worker.QueryPRObserve, worker.PRObserveParams{Path: repo})
	if !noPR.Observed || noPR.Number != 0 || noPR.Reason != "" {
		t.Fatalf("noPR = %+v", noPR)
	}

	// Failed lookup keeps repo/branch and surfaces reason.
	observing(r, github.LookupResult{}, errors.New("gh: not logged in; anonymous: rate limited"))
	failed := putInto[worker.PRObserveResult](t, r, conn, worker.QueryPRObserve, worker.PRObserveParams{Path: repo})
	if failed.Observed || failed.Repo != "github.com/owner/app" || failed.Branch != "main" || !strings.Contains(failed.Reason, "rate limited") {
		t.Fatalf("failed = %+v", failed)
	}
}

func TestObservePRUnobservableAndOutsideRoots(t *testing.T) {
	root := t.TempDir()
	r, conn := repoOn(t, root)
	plain := filepath.Join(root, "notes")
	_ = os.MkdirAll(plain, 0o755)
	noOrigin := gitRepo(t, filepath.Join(root, "no-origin"))
	detached := gitRepo(t, filepath.Join(root, "detached"))
	gitCmdIn(t, detached, "remote", "add", "origin", "https://github.com/owner/app.git")
	gitCmdIn(t, detached, "checkout", "--detach", "HEAD")
	notGithub := gitRepo(t, filepath.Join(root, "elsewhere"))
	gitCmdIn(t, notGithub, "remote", "add", "origin", "https://gitlab.com/owner/app.git")

	num := 1
	observing(r, github.LookupResult{PR: &github.PullRequest{Number: &num}}, nil)
	for _, tc := range []struct{ name, path, reason string }{
		{"plain dir", plain, "not a git checkout"},
		{"no remote", noOrigin, "no origin remote"},
		{"detached head", detached, "not on a branch"},
		{"non-github host", notGithub, "gitlab.com/owner/app"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			found := putInto[worker.PRObserveResult](t, r, conn, worker.QueryPRObserve, worker.PRObserveParams{Path: tc.path})
			if found.Observed || !strings.Contains(found.Reason, tc.reason) {
				t.Fatalf("%s = %+v", tc.name, found)
			}
		})
	}

	outside := gitRepo(t, filepath.Join(t.TempDir(), "outside"))
	_ = refusePut(t, r, conn, worker.QueryPRObserve, worker.PRObserveParams{Path: outside})
}
