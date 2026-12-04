package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/store"
)

const maxTranscriptQuery = 200

// transcriptSearchTimeout keeps one search from holding the store's single
// connection while a reader waits.
const transcriptSearchTimeout = 3 * time.Second

type transcriptSearchResponse struct {
	Matches   []store.TranscriptHit `json:"matches"`
	Truncated bool                  `json:"truncated"`
}

func (s *Server) handleSearchTranscript(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	query := strings.TrimSpace(q.Get("q"))
	if query == "" {
		writeError(w, http.StatusBadRequest, "q is required")
		return
	}
	if utf8.RuneCountInString(query) > maxTranscriptQuery {
		writeError(w, http.StatusBadRequest,
			"q exceeds 200 characters")

		return
	}
	for _, r := range query {
		if unicode.IsControl(r) {
			writeError(w, http.StatusBadRequest,
				"q contains a control character")

			return
		}
	}
	limit := 20
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			// Zero is not "no rows": the store would read it as "unset" and
			// answer with the default page, which is the opposite of the ask.
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		limit = n
	}
	if s.Store == nil {
		writeError(w, http.StatusServiceUnavailable, "store unavailable")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), transcriptSearchTimeout)
	defer cancel()
	matches, truncated, err := s.Store.SearchTranscript(ctx, store.TranscriptSearchOpts{
		Query: query,
		Limit: limit,
		Scope: taskScope(r),
	})
	if err != nil {
		// The store holds one connection; a search that ran out of its budget is
		// the daemon's answer to "too much to read", not a server fault.
		if errors.Is(err, context.DeadlineExceeded) {
			writeError(w, http.StatusGatewayTimeout, "search timed out")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if matches == nil {
		matches = []store.TranscriptHit{}
	}
	writeJSON(w, http.StatusOK, transcriptSearchResponse{Matches: matches, Truncated: truncated})
}
