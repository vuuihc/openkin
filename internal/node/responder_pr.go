package node

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/vuuihc/openkin/internal/github"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

func (r *Responder) observePR(ctx context.Context, asked worker.PRObserveParams) (worker.PRObserveResult, error) {
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.PRObserveResult{}, err
	}
	git, err := r.workspaceFor("which branch a checkout is on")
	if err != nil {
		return worker.PRObserveResult{Path: path, Reason: err.Error()}, nil
	}
	facts, err := git.InspectGit(ctx, path)
	if err != nil {
		return worker.PRObserveResult{}, err
	}
	switch {
	case !facts.IsGit:
		return worker.PRObserveResult{
			Path:   path,
			Reason: "this directory is not a git checkout, so it has no branch to look up",
		}, nil
	case facts.Repo == "":
		return worker.PRObserveResult{
			Path:   path,
			Branch: facts.Branch,
			Reason: "this checkout has no origin remote naming a repository on GitHub",
		}, nil
	case facts.Branch == "":
		return worker.PRObserveResult{
			Path:   path,
			Repo:   facts.Repo,
			Reason: "this checkout is not on a branch, so there is no branch to look up",
		}, nil
	}

	repo, ok := github.ParseCanonical(facts.Repo)
	if !ok {
		return worker.PRObserveResult{
			Path:   path,
			Branch: facts.Branch,
			Reason: fmt.Sprintf("%s is not a repository this machine can look up", facts.Repo),
		}, nil
	}
	observe := r.Observe
	if observe == nil {
		observe = github.ObserveHere
	}
	res, err := observe(ctx, repo, facts.Branch)
	if err != nil {
		return worker.PRObserveResult{
			Path:   path,
			Repo:   facts.Repo,
			Branch: facts.Branch,
			Reason: err.Error(),
		}, nil
	}
	out := worker.PRObserveResult{
		Path:     path,
		Repo:     facts.Repo,
		Branch:   facts.Branch,
		Observed: true,
		Source:   res.Source,
	}
	if pr := res.PR; pr != nil {
		out.Title = pr.Title
		out.URL = pr.URL
		out.State = pr.State
		out.Draft = pr.IsDraft
		out.BaseBranch = pr.BaseBranch
		out.HeadOID = pr.HeadOID
		out.CIState = pr.CI.State
		if pr.Number != nil {
			out.Number = *pr.Number
		}
		if summary, err := json.Marshal(pr.CI); err == nil {
			out.CISummary = string(summary)
		}
		if pr.ReviewsRead {
			// Only an answer crosses the hop. A failed read leaves the field
			// empty, which the Hub reads as "not read" and does not write.
			out.Reviews = pr.Reviews
		}
	}
	return out, nil
}
