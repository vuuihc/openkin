package api

import (
	"context"
	"strings"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

const workspaceGitTimeout = 5 * time.Second

func (s *Server) recordWhereTheWorkIs(ctx context.Context, t store.Task) store.Task {
	if s.Engine == nil || s.Store == nil || !s.Engine.RunsElsewhere(t) {
		return t
	}
	device := strings.TrimSpace(t.ExecutingDeviceID)
	if device == "" {
		return t
	}
	cwd, remote, err := s.Engine.RemoteWorkspaceCwd(ctx, t)
	if err != nil || !remote || strings.TrimSpace(cwd) == "" {
		return t
	}
	askCtx, cancel := context.WithTimeout(ctx, workspaceGitTimeout)
	defer cancel()

	var found worker.WorkspaceGitResult
	if err := s.askDeviceQuietly(askCtx, device, worker.QueryWorkspaceGit,
		worker.WorkspaceGitParams{Path: cwd}, &found); err != nil {
		return t
	}
	patch := store.TaskPatch{}
	if found.Repo != "" {
		patch.WorkspaceRepo = &found.Repo
	}
	if found.Branch != "" {
		patch.WorkspaceBranch = &found.Branch
	}
	if patch.WorkspaceRepo == nil && patch.WorkspaceBranch == nil {
		return t
	}
	if err := s.Store.UpdateTask(ctx, t.ID, patch); err != nil {
		return t
	}
	// The copy the caller answers with is updated too, so the screen that just
	// started this session has the repository and branch without asking again.
	t.WorkspaceRepo = found.Repo
	if found.Branch != "" {
		t.WorkspaceBranch = found.Branch
	}
	return t
}
