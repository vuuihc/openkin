package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/vuuihc/openkin/internal/store"
)

type queuedPromptEntry struct {
	ID             int64   `json:"id"`
	Prompt         string  `json:"prompt"`
	Agent          string  `json:"agent,omitempty"`
	Model          *string `json:"model,omitempty"`
	PermissionMode *string `json:"permission_mode,omitempty"`
	UserSeq        int     `json:"user_seq"`
	QueuedAt       int64   `json:"queued_at"`
	// Position is the delivery order: lower goes first, the id breaks a tie.
	Position int64 `json:"position"`
}

func queuedPromptEntries(pending []store.PendingPrompt) []queuedPromptEntry {
	entries := make([]queuedPromptEntry, 0, len(pending))
	for _, p := range pending {
		entries = append(entries, queuedPromptEntry{
			ID:             p.ID,
			Prompt:         p.Prompt,
			Agent:          p.Agent,
			Model:          p.Model,
			PermissionMode: p.PermissionMode,
			UserSeq:        p.UserSeq,
			QueuedAt:       p.QueuedAt,
			Position:       p.Position,
		})
	}
	return entries
}

// handleListQueuedPrompts is GET /api/tasks/{id}/prompts: the messages accepted
// for this task that are still waiting for a turn, in delivery order.
func (s *Server) handleListQueuedPrompts(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if _, err := s.Engine.Get(r.Context(), id); errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	pending, err := s.Store.ListPendingPrompts(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, queuedPromptEntries(pending))
}

func (s *Server) handleUpdateQueuedPromptOrder(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		IDs *[]int64 `json:"ids"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.IDs == nil {
		writeError(w, http.StatusBadRequest, "invalid order")
		return
	}
	pending, err := s.Store.SetPendingPromptOrder(r.Context(), id, *body.IDs)
	switch {
	case errors.Is(err, store.ErrPromptOrderInvalid):
		writeError(w, http.StatusBadRequest, "invalid order")
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, "not the current queue")
	case err != nil:
		writeError(w, http.StatusInternalServerError, err.Error())
	default:
		writeJSON(w, http.StatusOK, queuedPromptEntries(pending))
	}
}

// handleDeleteQueuedPrompt is DELETE /api/tasks/{id}/prompts/{promptID}: take a message back before it is delivered.
func (s *Server) handleDeleteQueuedPrompt(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	promptID, err := strconv.ParseInt(chi.URLParam(r, "promptID"), 10, 64)
	if err != nil || promptID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid prompt id")
		return
	}
	note, removed, err := s.Store.WithdrawPendingPrompt(r.Context(), id, promptID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !removed {
		writeError(w, http.StatusNotFound, "not queued")
		return
	}
	if note != nil {
		s.Engine.Bus().PublishEvent(*note)
	}
	w.WriteHeader(http.StatusNoContent)
}
