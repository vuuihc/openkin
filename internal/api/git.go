package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/workspace"
)

type gitBranchesResponse = workspace.BranchStatus

type gitCheckoutRequest struct {
	Cwd    string `json:"cwd"`
	Branch string `json:"branch"`
	// Device names the machine whose checkout moves.
	Device string `json:"device,omitempty"`
}

type gitCheckoutResponse struct {
	Cwd     string `json:"cwd"`
	Current string `json:"current"`
}

func (s *Server) handleGitBranches(w http.ResponseWriter, r *http.Request) {
	cwd := strings.TrimSpace(r.URL.Query().Get("cwd"))
	if cwd == "" {
		writeError(w, http.StatusBadRequest, "cwd is required")
		return
	}
	device := strings.TrimSpace(r.URL.Query().Get("device"))
	if !s.localDevice(device) {
		params := worker.GitBranchesParams{Path: cwd}
		if err := params.Validate(); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.askDeviceInto(w, r, device, worker.QueryGitBranches, params, &worker.GitBranchesResult{})
		return
	}
	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace unavailable")
		return
	}
	status, err := s.Workspace.ListBranches(r.Context(), cwd)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleGitCheckout(w http.ResponseWriter, r *http.Request) {
	var req gitCheckoutRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	req.Cwd = strings.TrimSpace(req.Cwd)
	req.Branch = strings.TrimSpace(req.Branch)
	req.Device = strings.TrimSpace(req.Device)
	if req.Cwd == "" || req.Branch == "" {
		writeError(w, http.StatusBadRequest, "cwd and branch are required")
		return
	}
	if !s.localDevice(req.Device) {
		// The machine checks its own roots; this side checks only what would
		// become an argument to its git.
		params := worker.GitCheckoutParams{Path: req.Cwd, Branch: req.Branch}
		if err := params.Validate(); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.askDeviceInto(w, r, req.Device, worker.QueryGitCheckout, params, &worker.GitCheckoutResult{})
		return
	}
	principal, _ := remote.PrincipalFromContext(r.Context())
	if !isOperator(principal) {
		writeError(w, http.StatusForbidden, "operator access required")
		return
	}
	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace unavailable")
		return
	}
	if err := s.Workspace.CheckoutBranch(r.Context(), req.Cwd, req.Branch); err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, workspace.ErrDirtySource) {
			status = http.StatusConflict
		} else if errors.Is(err, workspace.ErrGitUnavailable) {
			status = http.StatusServiceUnavailable
		} else if errors.Is(err, workspace.ErrNotGit) {
			status = http.StatusBadRequest
		}
		writeError(w, status, err.Error())
		return
	}
	// Re-read current branch after switch.
	status, err := s.Workspace.ListBranches(r.Context(), req.Cwd)
	if err != nil {
		writeJSON(w, http.StatusOK, gitCheckoutResponse{Cwd: req.Cwd, Current: req.Branch})
		return
	}
	current := status.Current
	if current == "" {
		current = req.Branch
	}
	writeJSON(w, http.StatusOK, gitCheckoutResponse{Cwd: status.Cwd, Current: current})
}
