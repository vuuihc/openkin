package api

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func (s *Server) handleListWorkerSteps(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "id")
	if _, err := s.Store.GetTask(r.Context(), taskID); errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	steps, err := s.Store.ListWorkerSteps(r.Context(), taskID, r.URL.Query().Get("execution_id"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if steps == nil {
		steps = []store.WorkerStep{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"steps": steps})
}

func (s *Server) handleCancelWorkerStep(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "id")
	executionID := chi.URLParam(r, "execution_id")
	stepIndex, err := strconv.Atoi(chi.URLParam(r, "step_index"))
	if err != nil || stepIndex < 0 {
		writeError(w, http.StatusBadRequest, "invalid step index")
		return
	}
	if _, err := s.Store.GetTask(r.Context(), taskID); errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	err = s.Engine.CancelWorkerStep(r.Context(), taskID, executionID, stepIndex)
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, task.ErrWorkerStepNotRunning):
		writeError(w, http.StatusConflict, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, err.Error())
	}
}
