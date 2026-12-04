package api

import (
	"net/http"
	"strconv"

	"github.com/vuuihc/openkin/internal/store"
)

func (s *Server) handleSessionCursor(w http.ResponseWriter, r *http.Request) {
	if s.Store == nil {
		writeError(w, http.StatusServiceUnavailable, "store unavailable")
		return
	}
	cursor, err := s.Store.CurrentHubSeq(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]int64{"cursor": cursor})
}

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	if s.Store == nil {
		writeError(w, http.StatusServiceUnavailable, "store unavailable")
		return
	}
	q := r.URL.Query()
	var since int64
	if raw := q.Get("updated_since"); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed < 0 {
			writeError(w, http.StatusBadRequest, "invalid updated_since")
			return
		}
		since = parsed
	}
	limit := 0
	if raw := q.Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		limit = parsed
	}
	page, err := s.Store.ListTaskChangesSince(r.Context(), since, limit, taskScope(r))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if page.Tasks == nil {
		page.Tasks = []store.Task{}
	}
	if page.Deleted == nil {
		page.Deleted = []string{}
	}
	writeJSON(w, http.StatusOK, page)
}
