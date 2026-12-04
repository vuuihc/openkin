package node

import (
	"context"
	"path/filepath"
	"strings"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/workspace"
)

func (r *Responder) workspaceChanges(ctx context.Context, asked worker.WorkspaceChangesParams) (worker.WorkspaceChangesResult, error) {
	// This is the one of the three that needs git: a change list is git's
	// answer, not the filesystem's.
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.WorkspaceChangesResult{}, err
	}
	git, err := r.workspaceFor("what changed in a directory")
	if err != nil {
		return worker.WorkspaceChangesResult{}, err
	}
	changes, err := git.ListBranchChanges(ctx, workspace.SharedMetadata(path))
	if err != nil {
		return worker.WorkspaceChangesResult{}, err
	}
	truncated := false
	if len(changes) > worker.MaxWorkspaceChanges {
		changes = changes[:worker.MaxWorkspaceChanges]
		truncated = true
	}
	// Never nil: a console reading this answer reads it as a list, and a checkout
	// with nothing changed has an empty one.
	wire := make([]worker.WorkspaceChange, 0, len(changes))
	for _, change := range changes {
		wire = append(wire, worker.WorkspaceChange{
			Path:      change.Path,
			OldPath:   change.OldPath,
			Status:    change.Status,
			Additions: change.Additions,
			Deletions: change.Deletions,
			Binary:    change.Binary,
		})
	}
	return worker.WorkspaceChangesResult{Path: path, Changes: wire, Truncated: truncated}, nil
}

func (r *Responder) workspaceTree(ctx context.Context, asked worker.WorkspaceTreeParams) (worker.WorkspaceTreeResult, error) {
	// No git needed: listing a directory is a question about a filesystem, and a
	// machine that has no git still has directories.
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.WorkspaceTreeResult{}, err
	}
	dir := strings.TrimSpace(asked.Dir)
	if dir == "" {
		dir = "."
	}
	entries, truncated, err := workspace.ListLiveTree(workspace.SharedMetadata(path), dir)
	if err != nil {
		return worker.WorkspaceTreeResult{}, err
	}
	// Never nil, for the same reason the change list never is.
	wire := make([]worker.WorkspaceTreeEntry, 0, len(entries))
	for _, entry := range entries {
		wire = append(wire, worker.WorkspaceTreeEntry{Name: entry.Name, Type: entry.Type, Size: entry.Size})
	}
	return worker.WorkspaceTreeResult{Path: path, Dir: dir, Entries: wire, Truncated: truncated}, nil
}

func (r *Responder) workspaceGit(ctx context.Context, asked worker.WorkspaceGitParams) (worker.WorkspaceGitResult, error) {
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.WorkspaceGitResult{}, err
	}
	git, err := r.workspaceFor("what a directory has checked out")
	if err != nil {
		return worker.WorkspaceGitResult{Path: path, Reason: err.Error()}, nil
	}
	facts, err := git.InspectGit(ctx, path)
	if err != nil {
		return worker.WorkspaceGitResult{}, err
	}
	return worker.WorkspaceGitResult{
		Path:          path,
		IsGit:         facts.IsGit,
		Repo:          facts.Repo,
		Branch:        facts.Branch,
		DefaultBranch: facts.DefaultBranch,
		Detached:      facts.Detached,
		Dirty:         facts.Dirty,
		Upstream:      facts.Upstream,
		HeadOID:       facts.HeadOID,
		Reason:        facts.Reason,
	}, nil
}

func (r *Responder) workspaceFiles(ctx context.Context, asked worker.WorkspaceFilesParams) (worker.WorkspaceFilesResult, error) {
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.WorkspaceFilesResult{}, err
	}
	git, err := r.workspaceFor("which files a directory has")
	if err != nil {
		return worker.WorkspaceFilesResult{}, err
	}
	limit := asked.Limit
	if limit <= 0 {
		limit = worker.MaxWorkspaceFiles
	}
	files, truncated, err := git.ListLiveFiles(ctx, workspace.SharedMetadata(path), asked.Query, limit)
	if err != nil {
		return worker.WorkspaceFilesResult{}, err
	}
	// Never nil, for the same reason the change list never is.
	wire := make([]string, 0, len(files))
	wire = append(wire, files...)
	return worker.WorkspaceFilesResult{Path: path, Files: wire, Truncated: truncated}, nil
}

func (r *Responder) workspaceFile(_ context.Context, asked worker.WorkspaceFileParams) (worker.WorkspaceFileResult, error) {
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.WorkspaceFileResult{}, err
	}
	file := strings.TrimSpace(asked.File)
	data, err := workspace.ReadLiveFile(workspace.SharedMetadata(path), file)
	if err != nil {
		return worker.WorkspaceFileResult{}, err
	}
	size := len(data)
	truncated := false
	if size > worker.MaxWorkspaceFile {
		data = workspace.TrimValidUTF8(data[:worker.MaxWorkspaceFile])
		truncated = true
	}
	return worker.WorkspaceFileResult{
		Path:      path,
		File:      filepath.ToSlash(file),
		Size:      int64(size),
		Content:   string(data),
		Truncated: truncated,
	}, nil
}
