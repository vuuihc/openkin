package node

import (
	"context"
	"strings"

	"github.com/vuuihc/openkin/internal/github"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/workspace"
)

// BranchCreateFunc starts a branch in one of this machine's checkouts.
type BranchCreateFunc func(ctx context.Context, git *workspace.Manager, dir, branch string) error

// PublishFunc publishes one of this machine's checkouts.
type PublishFunc func(ctx context.Context, git *workspace.Manager, req github.PublishRequest) (github.PublishOutcome, error)

func (r *Responder) branchCreate(ctx context.Context, asked worker.GitBranchCreateParams) (worker.GitBranchCreateResult, error) {
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.GitBranchCreateResult{}, err
	}
	git, err := r.workspaceFor("what branch a directory is on")
	if err != nil {
		return worker.GitBranchCreateResult{}, err
	}
	branch := strings.TrimSpace(asked.Branch)
	create := r.CreateBranch
	if create == nil {
		create = func(ctx context.Context, git *workspace.Manager, dir, branch string) error {
			return git.CreateBranch(ctx, dir, branch)
		}
	}
	if err := create(ctx, git, path, branch); err != nil {
		return worker.GitBranchCreateResult{}, err
	}
	status, err := git.ListBranches(ctx, path)
	if err != nil {
		return worker.GitBranchCreateResult{Cwd: path}, nil
	}
	return worker.GitBranchCreateResult{Cwd: status.Cwd, Current: status.Current}, nil
}

func (r *Responder) publishPR(ctx context.Context, asked worker.PRPublishParams) (worker.PRPublishResult, error) {
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.PRPublishResult{}, err
	}
	if _, err := r.workspaceFor("which branch a checkout is on"); err != nil {
		return worker.PRPublishResult{}, err
	}
	publish := r.Publish
	if publish == nil {
		publish = github.PublishHere
	}
	out, err := publish(ctx, r.Workspace, github.PublishRequest{
		Dir:   path,
		Title: strings.TrimSpace(asked.Title),
		Body:  asked.Body,
	})
	if err != nil {
		return worker.PRPublishResult{}, err
	}
	result := worker.PRPublishResult{
		Path:    out.Dir,
		Branch:  out.Branch,
		Number:  out.Number,
		URL:     out.URL,
		HeadOID: out.HeadOID,
		Blocked: out.Blocked,
		Reason:  out.Reason,
		Pushed:  out.Pushed,
	}
	if out.Repo.Owner != "" {
		result.Repo = out.Repo.Canonical()
	}
	if result.Path == "" {
		result.Path = path
	}
	if result.Blocked != "" && strings.TrimSpace(result.Reason) == "" {
		result.Reason = "this machine did not say why it would not publish this checkout"
	}
	return result, nil
}
