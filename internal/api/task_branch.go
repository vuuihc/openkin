package api

import (
	"errors"
	"net/http"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

var errSessionRunsHere = errors.New(
	"this session runs on this machine, and this Hub only writes in the checkouts of the machines it is paired with")

const errSessionRunsHereCode = "session_runs_here"

// writeSessionRunsHere answers a write the Hub will not do for this session.
func writeSessionRunsHere(w http.ResponseWriter) {
	writeJSON(w, http.StatusConflict, map[string]string{
		"error": errSessionRunsHere.Error(),
		"code":  errSessionRunsHereCode,
	})
}

type createTaskBranchResponse = worker.GitBranchCreateResult

func (s *Server) handleCreateTaskBranch(w http.ResponseWriter, r *http.Request) {
	t, ok := s.sourceTask(w, r)
	if !ok {
		return
	}
	if s.Engine == nil || !s.Engine.RunsElsewhere(t) {
		writeSessionRunsHere(w)
		return
	}
	dir, ok := s.remoteWorkspacePath(w, r, t)
	if !ok {
		return
	}

	var answer worker.GitBranchCreateResult
	if !s.askDeviceResult(w, r.Context(), t.ExecutingDeviceID, worker.QueryGitBranchCreate,
		worker.GitBranchCreateParams{Path: dir, Branch: workspace.TaskBranch(t.ID)}, &answer) {
		return
	}
	if answer.Current != "" {
		moved := answer.Current
		_ = s.Store.UpdateTask(r.Context(), t.ID, store.TaskPatch{WorkspaceBranch: &moved})
	}
	writeJSON(w, http.StatusOK, answer)
}
