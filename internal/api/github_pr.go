package api

import (
	"net/http"

	"github.com/go-chi/chi/v5"
)

func (s *Server) handleTaskPR(w http.ResponseWriter, r *http.Request) {
	if s.GitHub == nil {
		writeError(w, http.StatusServiceUnavailable, "github unavailable")
		return
	}
	snapshot, err := s.GitHub.SnapshotForTask(r.Context(), chi.URLParam(r, "id"), false)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snapshot)
}

func (s *Server) handleRefreshTaskPR(w http.ResponseWriter, r *http.Request) {
	if s.GitHub == nil {
		writeError(w, http.StatusServiceUnavailable, "github unavailable")
		return
	}
	snapshot, err := s.GitHub.SnapshotForTask(r.Context(), chi.URLParam(r, "id"), true)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snapshot)
}
