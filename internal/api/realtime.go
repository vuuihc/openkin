package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

const (
	// sseHeartbeat keeps idle connections alive through proxies that would
	// otherwise close them, and is the only thing a quiet Hub sends.
	sseHeartbeat = 15 * time.Second
	// longPollDefault is how long a poll waits before answering "nothing yet".
	longPollDefault  = 25 * time.Second
	longPollMax      = 60 * time.Second
	principalRecheck = 10 * time.Second
)

func (s *Server) handleEventStream(w http.ResponseWriter, r *http.Request) {
	if s.Engine == nil {
		writeError(w, http.StatusServiceUnavailable, "engine unavailable")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	sub := s.Engine.Bus().SubscribeFor(taskScope(r))
	if sub == nil {
		writeError(w, http.StatusServiceUnavailable, "event stream unavailable")
		return
	}
	defer s.Engine.Bus().Unsubscribe(sub)

	header := w.Header()
	header.Set("Content-Type", "text/event-stream")
	header.Set("Cache-Control", "no-cache")
	header.Set("Connection", "keep-alive")
	// nginx buffers proxied responses by default, which would hold every frame.
	header.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	if _, err := io.WriteString(w, "retry: 3000\n\n"); err != nil {
		return
	}
	flusher.Flush()

	ctx := r.Context()
	heartbeat := time.NewTicker(sseHeartbeat)
	defer heartbeat.Stop()
	recheck := time.NewTicker(principalRecheck)
	defer recheck.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-recheck.C:
			if !s.principalStillValid(ctx) {
				return
			}
		case <-heartbeat.C:
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case msg, ok := <-sub:
			if !ok {
				return
			}
			payload, err := json.Marshal(msg)
			if err != nil {
				continue
			}
			if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", msg.Kind, payload); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (s *Server) principalStillValid(ctx context.Context) bool {
	principal, ok := remote.PrincipalFromContext(ctx)
	if !ok {
		return false
	}
	token, _ := remote.TokenFromContext(ctx)
	return s.credentialStillValid(ctx, principal, token)
}

// credentialStillValid is the decision itself, split out from the request so it
// can be exercised without a live stream.
func (s *Server) credentialStillValid(ctx context.Context, principal remote.Principal, token string) bool {
	if principal.Kind == remote.PrincipalMaster {
		return true
	}
	if token == "" {
		return false
	}
	switch principal.Kind {
	case remote.PrincipalDevice:
		if s.Store == nil {
			return false
		}
		active, err := s.Store.DeviceActive(ctx, principal.DeviceID)
		return err == nil && active
	case remote.PrincipalUser:
		if s.Accounts == nil {
			return false
		}
		_, err := s.Accounts.Authenticate(ctx, token)
		return err == nil
	default:
		return false
	}
}

func (s *Server) handleSessionsWait(w http.ResponseWriter, r *http.Request) {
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
	timeout := longPollDefault
	if raw := q.Get("timeout"); raw != "" {
		seconds, err := strconv.Atoi(raw)
		if err != nil || seconds < 0 {
			writeError(w, http.StatusBadRequest, "invalid timeout")
			return
		}
		timeout = time.Duration(seconds) * time.Second
		if timeout > longPollMax {
			timeout = longPollMax
		}
	}

	if page, err := s.Store.ListTaskChangesSince(r.Context(), since, 0, taskScope(r)); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	} else if len(page.Tasks) > 0 || len(page.Deleted) > 0 {
		writeJSON(w, http.StatusOK, page)
		return
	}

	var sub chan task.WSMessage
	if s.Engine != nil {
		sub = s.Engine.Bus().SubscribeFor(taskScope(r))
		if sub == nil {
			writeError(w, http.StatusServiceUnavailable, "wait unavailable")
			return
		}
		defer s.Engine.Bus().Unsubscribe(sub)
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-r.Context().Done():
		return
	case <-timer.C:
	case _, ok := <-sub:
		if !ok {
			return
		}
	}
	page, err := s.Store.ListTaskChangesSince(r.Context(), since, 0, taskScope(r))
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
