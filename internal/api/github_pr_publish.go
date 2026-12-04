package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

// publishPRRequest is the sheet's two boxes, as the person left them.
type publishPRRequest struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

const publishPRBodyLimit = 512 << 10

func (s *Server) handlePublishTaskPR(w http.ResponseWriter, r *http.Request) {
	if s.GitHub == nil {
		writeError(w, http.StatusServiceUnavailable, "github unavailable")
		return
	}
	t, ok := s.sourceTask(w, r)
	if !ok {
		return
	}
	var req publishPRRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, publishPRBodyLimit)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	if err := worker.ValidatePRWords(req.Title, req.Body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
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

	var answer worker.PRPublishResult
	if !s.askDeviceResult(w, r.Context(), t.ExecutingDeviceID, worker.QueryPRPublish,
		worker.PRPublishParams{Path: dir, Title: req.Title, Body: req.Body}, &answer) {
		return
	}
	report, err := s.GitHub.RecordPublish(r.Context(), t.ID, req.Title, answer)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, report)
}
