package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/oklog/ulid/v2"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/routines"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func (s *Server) routineDevice(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		device := strings.TrimSpace(r.URL.Query().Get("device"))
		if s.localDevice(device) {
			next.ServeHTTP(w, r)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, worker.MaxRoutineBody))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				writeError(w, http.StatusRequestEntityTooLarge,
					"the routine request body is too large")

				return
			}
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		query := r.URL.Query()
		query.Del("device")
		path := r.URL.EscapedPath()
		if encoded := query.Encode(); encoded != "" {
			path += "?" + encoded
		}
		asked := worker.RoutinesParams{Method: r.Method, Path: path, Body: body}
		if err := asked.Validate(); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		var answer worker.RoutinesResult
		if err := s.askDeviceQuietly(r.Context(), device, worker.QueryRoutines, asked, &answer); err != nil {
			writeMachineQueryError(w, err)
			return
		}
		if answer.ContentType != "" {
			w.Header().Set("Content-Type", answer.ContentType)
		}
		status := answer.Status
		switch {
		case status == http.StatusUnauthorized, status == http.StatusTooManyRequests:
			status = http.StatusBadGateway
		case status < 100 || status > 599:
			status = http.StatusBadGateway
		}
		w.WriteHeader(status)
		if len(answer.Body) > 0 {
			_, _ = w.Write(answer.Body)
		}
	})
}

type createRoutineBody struct {
	Title     string `json:"title"`
	ProjectID string `json:"project_id"`
	Cwd       string `json:"cwd"`
	Agent     string `json:"agent"`
	// Model is optional; empty means the agent's own default.
	Model           string `json:"model"`
	PermissionMode  string `json:"permission_mode"`
	Prompt          string `json:"prompt"`
	IntervalSecs    int64  `json:"interval_secs"`
	Enabled         *bool  `json:"enabled"`
	MissedRunPolicy string `json:"missed_run_policy"`
	Lane            string `json:"lane"`
	// Recurrence is a wall-clock rule as JSON, empty for an interval routine.
	Recurrence string `json:"recurrence"`
	// ConversationMode is "continue" (default) or "fresh".
	ConversationMode string `json:"conversation_mode"`
	// NextDueAt optional; default = now (fires on next tick / run-now).
	NextDueAt *int64 `json:"next_due_at"`
}

// previewRoutineBody asks what a rule would mean before it is saved.
type previewRoutineBody struct {
	Recurrence string `json:"recurrence"`
}

type patchRoutineBody struct {
	Title           *string `json:"title"`
	ProjectID       *string `json:"project_id"`
	Cwd             *string `json:"cwd"`
	Agent           *string `json:"agent"`
	Model           *string `json:"model"` // "" clears back to the agent default
	PermissionMode  *string `json:"permission_mode"`
	Prompt          *string `json:"prompt"`
	IntervalSecs    *int64  `json:"interval_secs"`
	Enabled         *bool   `json:"enabled"`
	NextDueAt       *int64  `json:"next_due_at"`
	MissedRunPolicy *string `json:"missed_run_policy"`
	Lane            *string `json:"lane"`
	Recurrence      *string `json:"recurrence"`
	// ConversationMode is "continue" or "fresh"; empty is refused rather than read as "reset to the default", because a partial update must not...
	ConversationMode *string `json:"conversation_mode"`
}

func conversationModeValue(raw string) (string, bool) {
	mode := strings.ToLower(strings.TrimSpace(raw))
	switch mode {
	case "", store.ConversationContinue:
		return store.ConversationContinue, true
	case store.ConversationFresh:
		return store.ConversationFresh, true
	}
	return "", false
}

func (s *Server) handleListRoutines(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	routineID := strings.TrimSpace(q.Get("routine_id"))
	query := q.Get("q")
	explicitPage := q.Get("page") != "" || q.Get("cursor") != "" || query != "" || routineID != ""
	opts := store.ListRoutinesOpts{
		ProjectID:  q.Get("project_id"),
		Before:     q.Get("cursor"),
		Query:      query,
		Summary:    explicitPage,
		Cwd:        strings.TrimSpace(q.Get("cwd")),
		FailedOnly: strings.EqualFold(strings.TrimSpace(q.Get("outcome")), "failed"),
	}
	if v := q.Get("enabled"); v != "" {
		b := v == "1" || strings.EqualFold(v, "true")
		opts.Enabled = &b
	}
	if lim := q.Get("limit"); lim != "" {
		if n, err := strconv.Atoi(lim); err == nil {
			opts.Limit = n
		}
	}
	page, err := s.Store.ListRoutinesPage(r.Context(), opts)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if page.Routines == nil {
		page.Routines = []store.Routine{}
	}
	// Optional: include recent runs feed when ?runs=1
	if q.Get("runs") == "1" {
		limit := 50
		if lim := r.URL.Query().Get("runs_limit"); lim != "" {
			if n, err := strconv.Atoi(lim); err == nil && n > 0 {
				limit = n
			}
		}
		runsOpts := store.ListTasksOpts{
			RoutineID: "*", Limit: limit + 1, Before: q.Get("runs_cursor"),
			Summary: opts.Summary, Scope: taskScope(r), Archived: store.ArchivedExclude,
		}
		if routineID != "" {
			runsOpts.RoutineID = routineID
		}
		runs, err := s.Store.ListTasks(r.Context(), runsOpts)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if runs == nil {
			runs = []store.Task{}
		}
		for i := range runs {
			runs[i].Prompt = ""
		}
		moreRuns := len(runs) > limit
		if moreRuns {
			runs = runs[:limit]
		}
		runsCursor := ""
		if moreRuns {
			runsCursor = runs[len(runs)-1].ID
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"routines": page.Routines, "runs": runs,
			"next_cursor": page.NextCursor, "has_more": page.HasMore,
			"runs_next_cursor": runsCursor, "runs_has_more": moreRuns,
		})
		return
	}
	if !explicitPage {
		writeJSON(w, http.StatusOK, page.Routines)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (s *Server) handleCreateRoutine(w http.ResponseWriter, r *http.Request) {
	var body createRoutineBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	body.Cwd = strings.TrimSpace(body.Cwd)
	body.Prompt = strings.TrimSpace(body.Prompt)
	if body.Cwd == "" || body.Prompt == "" {
		writeError(w, http.StatusBadRequest, "cwd and prompt are required")
		return
	}
	recurrence, err := routines.ParseRecurrence(body.Recurrence)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	intervalSecs := body.IntervalSecs
	if recurrence != nil && intervalSecs <= 0 {
		// A wall-clock routine's pace is the rule's own period. Asking the
		// user for an interval they will never see honoured would be noise.
		intervalSecs = recurrence.NominalIntervalSeconds(time.Now())
	}
	if intervalSecs <= 0 {
		writeError(w, http.StatusBadRequest, "interval_secs must be > 0")
		return
	}
	now := time.Now().UnixMilli()
	enabled := true
	if body.Enabled != nil {
		enabled = *body.Enabled
	}
	next := now
	if body.NextDueAt != nil && *body.NextDueAt > 0 {
		next = *body.NextDueAt
	} else if recurrence != nil {
		at, ok := ruleFirstRun(recurrence, time.UnixMilli(now))
		if !ok {
			writeError(w, http.StatusBadRequest, "recurrence has no future occurrence")
			return
		}
		next = at
	}
	agent := strings.TrimSpace(body.Agent)
	if agent == "" {
		agent = "kin"
	}
	perm := strings.TrimSpace(body.PermissionMode)
	if perm == "" {
		perm = "default"
	}
	model := strings.TrimSpace(body.Model)
	conversationMode, ok := conversationModeValue(body.ConversationMode)
	if !ok {
		writeError(w, http.StatusBadRequest, "conversation_mode must be continue or fresh")
		return
	}
	policy := strings.ToLower(strings.TrimSpace(body.MissedRunPolicy))
	if policy == "" {
		policy = "coalesce"
	}
	if policy != "coalesce" && policy != "skip" {
		writeError(w, http.StatusBadRequest, "missed_run_policy must be coalesce or skip")
		return
	}
	if err := s.validateTaskCreateRequest(r.Context(), task.CreateRequest{
		Agent:          agent,
		PermissionMode: perm,
	}); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	lane := strings.TrimSpace(body.Lane)
	if lane == "" {
		lane = "routine"
	}
	projectID := strings.TrimSpace(body.ProjectID)
	if projectID == "" {
		if resolved, err := s.Store.ResolveProjectIDForCwd(r.Context(), body.Cwd); err == nil {
			projectID = resolved
		}
	}
	title := strings.TrimSpace(body.Title)
	if title == "" {
		// Truncate prompt as fallback title.
		runes := []rune(body.Prompt)
		if len(runes) > 48 {
			title = string(runes[:48]) + "…"
		} else {
			title = body.Prompt
		}
	}
	rec := store.Routine{
		ID:               ulid.Make().String(),
		ProjectID:        projectID,
		Cwd:              body.Cwd,
		Agent:            agent,
		Model:            model,
		PermissionMode:   perm,
		Prompt:           body.Prompt,
		IntervalSecs:     intervalSecs,
		Enabled:          enabled,
		NextDueAt:        next,
		CreatedAt:        now,
		Title:            title,
		MissedRunPolicy:  policy,
		Lane:             lane,
		Recurrence:       body.Recurrence,
		ConversationMode: conversationMode,
	}
	if err := s.Store.InsertRoutine(r.Context(), rec); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, rec)
}

func ruleFirstRun(rule *routines.Recurrence, now time.Time) (int64, bool) {
	at, ok := rule.Next(now)
	if !ok {
		return 0, false
	}
	return at.UnixMilli(), true
}

func nextDueAfterRuleChange(rule *routines.Recurrence, intervalSecs int64, now time.Time) (int64, bool) {
	if rule != nil {
		return ruleFirstRun(rule, now)
	}
	if intervalSecs <= 0 {
		intervalSecs = 60
	}
	return now.Add(time.Duration(intervalSecs) * time.Second).UnixMilli(), true
}

func (s *Server) handlePreviewRoutine(w http.ResponseWriter, r *http.Request) {
	var body previewRoutineBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	rule, err := routines.ParseRecurrence(body.Recurrence)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if rule == nil {
		writeError(w, http.StatusBadRequest, "recurrence is required")
		return
	}
	now := time.Now()
	next, ok := ruleFirstRun(rule, now)
	if !ok {
		writeError(w, http.StatusBadRequest, "recurrence has no future occurrence")
		return
	}
	writeJSON(w, http.StatusOK, map[string]int64{
		"next_due_at": next,
	})
}

func (s *Server) handleGetRoutine(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	rec, err := s.Store.GetRoutine(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handlePatchRoutine(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body patchRoutineBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	if body.IntervalSecs != nil && *body.IntervalSecs <= 0 {
		writeError(w, http.StatusBadRequest, "interval_secs must be > 0")
		return
	}
	patch := store.RoutinePatch{
		Title:           body.Title,
		ProjectID:       body.ProjectID,
		Cwd:             body.Cwd,
		Agent:           body.Agent,
		PermissionMode:  body.PermissionMode,
		Prompt:          body.Prompt,
		IntervalSecs:    body.IntervalSecs,
		Enabled:         body.Enabled,
		NextDueAt:       body.NextDueAt,
		MissedRunPolicy: body.MissedRunPolicy,
		Lane:            body.Lane,
	}
	if body.Model != nil {
		// Empty is meaningful here: it clears the model back to whatever the
		// agent chooses, which is how create spells "no model".
		model := strings.TrimSpace(*body.Model)
		patch.Model = &model
	}
	if body.ConversationMode != nil {
		mode, ok := conversationModeValue(*body.ConversationMode)
		if !ok {
			writeError(w, http.StatusBadRequest, "conversation_mode must be continue or fresh")
			return
		}
		patch.ConversationMode = &mode
	}
	current, err := s.Store.GetRoutine(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if body.MissedRunPolicy != nil {
		policy := strings.ToLower(strings.TrimSpace(*body.MissedRunPolicy))
		if policy != "coalesce" && policy != "skip" {
			writeError(w, http.StatusBadRequest, "missed_run_policy must be coalesce or skip")
			return
		}
		patch.MissedRunPolicy = &policy
	}
	if body.Recurrence != nil {
		rule, err := routines.ParseRecurrence(*body.Recurrence)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		patch.Recurrence = body.Recurrence
		if body.NextDueAt == nil {
			at, ok := nextDueAfterRuleChange(rule, current.IntervalSecs, time.Now())
			if !ok {
				writeError(w, http.StatusBadRequest, "recurrence has no future occurrence")
				return
			}
			patch.NextDueAt = &at
		}
	}
	if body.Cwd != nil {
		cwd := strings.TrimSpace(*body.Cwd)
		if cwd == "" {
			// Create refuses an empty directory; a patch that accepted one would
			// leave a routine no run could start in.
			writeError(w, http.StatusBadRequest, "cwd must not be empty")
			return
		}
		patch.Cwd = &cwd
		if body.ProjectID == nil && cwd != current.Cwd {
			resolved, err := s.Store.ResolveProjectIDForCwd(r.Context(), cwd)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			patch.ProjectID = &resolved
		}
	}
	effectiveAgent := current.Agent
	if body.Agent != nil {
		effectiveAgent = strings.TrimSpace(*body.Agent)
		if effectiveAgent == "" {
			writeError(w, http.StatusBadRequest, "agent must not be empty")
			return
		}
		patch.Agent = &effectiveAgent
	}
	effectivePermission := current.PermissionMode
	if body.PermissionMode != nil {
		effectivePermission = strings.TrimSpace(*body.PermissionMode)
	}
	if err := s.validateTaskCreateRequest(r.Context(), task.CreateRequest{
		Agent:          effectiveAgent,
		PermissionMode: effectivePermission,
	}); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.Store.UpdateRoutine(r.Context(), id, patch); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	rec, err := s.Store.GetRoutine(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handleDeleteRoutine(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := s.Store.DeleteRoutine(r.Context(), id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		if errors.Is(err, store.ErrConflict) {
			writeError(w, http.StatusConflict, "routine has a dispatch in progress")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleRunRoutineNow(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if s.RunRoutine == nil {
		writeError(w, http.StatusServiceUnavailable, "routine scheduler unavailable")
		return
	}
	t, err := s.RunRoutine(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		if errors.Is(err, store.ErrConflict) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, t)
}

func (s *Server) handleRoutineUnreadCount(w http.ResponseWriter, r *http.Request) {
	n, err := s.Store.CountUnreadRoutineRuns(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"count": n})
}

func (s *Server) handleRoutineHealth(w http.ResponseWriter, r *http.Request) {
	health, err := s.Store.RoutineHealthSnapshot(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, health)
}

func (s *Server) handleMarkRoutineRunRead(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskID")
	if err := s.Store.MarkRoutineRunRead(r.Context(), taskID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	t, err := s.Store.GetTask(r.Context(), taskID)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]string{"ok": "true"})
		return
	}
	// Push task_update so sidebar unread pill and feed cards clear.
	if s.Engine != nil {
		s.Engine.PublishTask(t)
	}
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleMarkAllRoutineRunsRead(w http.ResponseWriter, r *http.Request) {
	n, err := s.Store.MarkAllRoutineRunsRead(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"marked": n})
}
