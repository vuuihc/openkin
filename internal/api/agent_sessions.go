package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

type agentSessionResponse struct {
	ID            string   `json:"id"`
	AgentID       string   `json:"agent_id"`
	DeviceID      string   `json:"device_id,omitempty"`
	ExternalRef   string   `json:"external_ref"`
	Title         string   `json:"title"`
	Cwd           string   `json:"cwd"`
	ProjectID     string   `json:"project_id,omitempty"`
	ProjectLabel  string   `json:"project_label,omitempty"`
	Status        string   `json:"status"`
	Capabilities  []string `json:"capabilities,omitempty"`
	SourceCursor  string   `json:"source_cursor,omitempty"`
	ContentDigest string   `json:"content_digest,omitempty"`
	FirstSeenAt   int64    `json:"first_seen_at"`
	LastSeenAt    int64    `json:"last_seen_at"`
	UpdatedAt     int64    `json:"updated_at"`
	Linked        bool     `json:"linked"`
}

type agentSessionListPageResponse struct {
	Items      []agentSessionResponse `json:"items"`
	NextCursor string                 `json:"next_cursor,omitempty"`
}

type agentSessionHistoryResponse struct {
	Items      []agentHistoryItem `json:"items"`
	NextCursor string             `json:"next_cursor,omitempty"`
	// PrevCursor is where the page that is immediately older than this one begins.
	PrevCursor string `json:"prev_cursor,omitempty"`
	SourceRev  string `json:"source_rev,omitempty"`
	// Truncated says this page is not the whole rest of the transcript and following NextCursor will not get the rest: the machine that read it hit its own frame budget.
	Truncated bool `json:"truncated,omitempty"`
}

type agentSessionAttachRequest struct {
	TaskID         string `json:"task_id,omitempty"`
	Prompt         string `json:"prompt,omitempty"`
	Cwd            string `json:"cwd,omitempty"`
	Title          string `json:"title,omitempty"`
	PermissionMode string `json:"permission_mode,omitempty"`
}

type agentSessionImportResponse struct {
	Imported  int               `json:"imported"`
	Providers map[string]int    `json:"providers"`
	Errors    map[string]string `json:"errors,omitempty"`
	// Truncated reports that a machine had more sessions than one import carries.
	Truncated bool `json:"truncated,omitempty"`
}

type agentSessionAttachResponse struct {
	Task    store.Task             `json:"task"`
	Binding store.TaskAgentSession `json:"binding"`
}

type agentHistoryItem struct {
	AgentID     string `json:"agent_id"`
	ExternalRef string `json:"external_ref"`
	MessageID   string `json:"message_id"`
	Kind        string `json:"kind,omitempty"`
	Role        string `json:"role"`
	ToolName    string `json:"tool_name,omitempty"`
	Text        string `json:"text"`
	OccurredAt  int64  `json:"occurred_at"`
	SourceRev   string `json:"source_rev"`
	// Truncated says Text is the beginning of a longer message.
	Truncated bool `json:"truncated,omitempty"`
}

func sessionMessageTime(at time.Time) int64 {
	if at.IsZero() {
		return 0
	}
	return at.UnixMilli()
}

func parseBoolQueryPtr(r *http.Request, key string) (*bool, error) {
	raw := r.URL.Query().Get(key)
	if raw == "" {
		return nil, nil
	}
	v, err := strconv.ParseBool(raw)
	if err != nil {
		return nil, fmt.Errorf("%s must be a boolean", key)
	}
	return &v, nil
}

func (s *Server) listAgentSessionPageItems(r *http.Request, limit int, beforeUpdatedAt int64, beforeID string) ([]agentSessionResponse, []store.AgentSession, error) {
	linked, err := parseBoolQueryPtr(r, "linked")
	if err != nil {
		return nil, nil, err
	}
	rows, err := s.Store.ListAgentSessions(r.Context(), store.AgentSessionListOpts{
		AgentID:         r.URL.Query().Get("agent"),
		Query:           r.URL.Query().Get("q"),
		Cwd:             r.URL.Query().Get("cwd"),
		Linked:          linked,
		BeforeUpdatedAt: beforeUpdatedAt,
		BeforeID:        beforeID,
		Limit:           limit,
	})
	if err != nil {
		return nil, nil, err
	}
	out := make([]agentSessionResponse, 0, len(rows))
	for _, row := range rows {
		out = append(out, s.agentSessionResponse(r, row))
	}
	return out, rows, nil
}

func (s *Server) handleListAgentSessions(w http.ResponseWriter, r *http.Request) {
	limit, err := parseAgentSessionLimit(r.URL.Query().Get("limit"), 100, 500)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	out, _, err := s.listAgentSessionPageItems(r, limit, 0, "")
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "must be a boolean") {
			status = http.StatusBadRequest
		}
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleListAgentSessionsPage(w http.ResponseWriter, r *http.Request) {
	limit, err := parseAgentSessionLimit(r.URL.Query().Get("limit"), 100, 500)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var beforeUpdatedAt int64
	var beforeID string
	if cursor := strings.TrimSpace(r.URL.Query().Get("before")); cursor != "" {
		parts := strings.SplitN(cursor, ":", 2)
		if len(parts) != 2 || parts[1] == "" {
			writeError(w, http.StatusBadRequest, "invalid session cursor")
			return
		}
		beforeUpdatedAt, err = strconv.ParseInt(parts[0], 10, 64)
		if err != nil || beforeUpdatedAt <= 0 {
			writeError(w, http.StatusBadRequest, "invalid session cursor")
			return
		}
		beforeID = parts[1]
	}
	out, rows, err := s.listAgentSessionPageItems(r, limit, beforeUpdatedAt, beforeID)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "must be a boolean") {
			status = http.StatusBadRequest
		}
		writeError(w, status, err.Error())
		return
	}
	next := ""
	if len(rows) == limit {
		last := rows[len(rows)-1]
		next = fmt.Sprintf("%d:%s", last.UpdatedAt, last.ID)
	}
	writeJSON(w, http.StatusOK, agentSessionListPageResponse{Items: out, NextCursor: next})
}

func (s *Server) handleGetAgentSession(w http.ResponseWriter, r *http.Request) {
	row, err := s.Store.GetAgentSessionByID(r.Context(), chi.URLParam(r, "id"))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "agent session not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.agentSessionResponse(r, row))
}

func parseAgentSessionLimit(raw string, fallback, maximum int) (int, error) {
	if raw == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > maximum {
		return 0, fmt.Errorf("limit must be between 1 and %d", maximum)
	}
	return n, nil
}

func parseAgentHistoryDirection(r *http.Request) (cursor, before string, tail bool, err error) {
	cursor = r.URL.Query().Get("cursor")
	before = r.URL.Query().Get("before")
	if raw := r.URL.Query().Get("tail"); raw != "" {
		tail, err = strconv.ParseBool(raw)
		if err != nil {
			return "", "", false, fmt.Errorf("tail must be a boolean")
		}
	}
	// The same bound the wire applies, for the reason given at both call sites:
	// the value is the provider's, and this route can only bound its length.
	for _, field := range []struct{ name, value string }{{"cursor", cursor}, {"before", before}} {
		if len(field.value) > worker.MaxAgentHistoryCursor {
			return "", "", false, fmt.Errorf("%s must be at most %d bytes", field.name, worker.MaxAgentHistoryCursor)
		}
	}
	if tail && (cursor != "" || before != "") {
		return "", "", false, fmt.Errorf("tail cannot be combined with a cursor")
	}
	if cursor != "" && before != "" {
		return "", "", false, fmt.Errorf("cursor and before are mutually exclusive")
	}
	return cursor, before, tail, nil
}

func (s *Server) handleImportAgentSessions(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Agents []string `json:"agents,omitempty"`
		Limit  int      `json:"limit,omitempty"`
		// DeviceID names the machine whose sessions to import.
		DeviceID string `json:"device_id,omitempty"`
	}
	if r.Body != nil {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil &&
			!errors.Is(err, http.ErrBodyReadAfterClose) {
			// An empty body is equivalent to importing all providers.
			if err.Error() != "EOF" {
				writeError(w, http.StatusBadRequest, "invalid json")
				return
			}
		}
	}
	if !s.localDevice(body.DeviceID) {
		s.importDeviceSessions(w, r, strings.TrimSpace(body.DeviceID), body.Agents, body.Limit)
		return
	}
	if s.Agents == nil {
		writeError(w, http.StatusServiceUnavailable, "agent session discovery is unavailable")
		return
	}
	ids := body.Agents
	explicitAgents := len(ids) > 0
	if len(ids) > 32 {
		writeError(w, http.StatusBadRequest, "agents must contain at most 32 ids")
		return
	}
	if len(ids) == 0 {
		ids = s.Agents.IDs()
	}
	limit := body.Limit
	if limit <= 0 || limit > 500 {
		limit = 500
	}
	result := agentSessionImportResponse{Providers: map[string]int{}, Errors: map[string]string{}}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		sessions, err := s.Agents.ListSessions(r.Context(), id, agent.SessionQuery{Limit: limit})
		if err != nil {
			if errors.Is(err, agent.ErrSessionCatalogUnavailable) && !explicitAgents {
				continue
			}
			result.Errors[id] = err.Error()
			continue
		}
		for _, session := range sessions {
			row, err := s.Store.UpsertAgentSession(r.Context(), fromAgentSession(session, s.DesktopID))
			if err != nil {
				result.Errors[id] = err.Error()
				continue
			}
			result.Imported++
			result.Providers[row.AgentID]++
		}
	}
	if len(result.Errors) == 0 {
		result.Errors = nil
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) importDeviceSessions(w http.ResponseWriter, r *http.Request, device string, agents []string, limit int) {
	if len(agents) > 32 {
		writeError(w, http.StatusBadRequest, "agents must contain at most 32 ids")
		return
	}
	if limit <= 0 || limit > worker.MaxAgentQuery {
		limit = worker.MaxAgentQuery
	}
	ids := agents
	if len(ids) == 0 {
		// One question with no agent is "every provider you have", which is the
		// same question the scan above asks this machine's registry.
		ids = []string{""}
	}
	result := agentSessionImportResponse{Providers: map[string]int{}, Errors: map[string]string{}}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" && len(agents) > 0 {
			continue
		}
		var answer worker.AgentSessionsResult
		params := worker.AgentSessionsParams{Agent: id, Limit: limit}
		if err := params.Validate(); err != nil {
			result.Errors[id] = err.Error()
			continue
		}
		if err := s.askDeviceQuietly(r.Context(), device, worker.QueryAgentSessions, params, &answer); err != nil {
			// A machine that is away, or that has no session catalog at all, is
			// an answer about the machine rather than about one provider of it.
			writeMachineQueryError(w, err)
			return
		}
		for provider, reason := range answer.Errors {
			result.Errors[provider] = reason
		}
		for _, session := range answer.Sessions {
			row, err := s.Store.UpsertAgentSession(r.Context(), fromAgentSession(agentSessionFromWire(session), device))
			if err != nil {
				result.Errors[session.AgentID] = err.Error()
				continue
			}
			result.Imported++
			result.Providers[row.AgentID]++
		}
		if answer.Truncated {
			result.Truncated = true
		}
	}
	if len(result.Errors) == 0 {
		result.Errors = nil
	}
	writeJSON(w, http.StatusOK, result)
}

func agentSessionFromWire(session worker.AgentSession) agent.SessionInfo {
	out := agent.SessionInfo{
		AgentID:       session.AgentID,
		ExternalRef:   session.ExternalRef,
		SourceURI:     session.SourceURI,
		Title:         session.Title,
		Cwd:           session.Cwd,
		Status:        session.Status,
		SourceCursor:  session.SourceCursor,
		ContentDigest: session.ContentDigest,
	}
	for _, capability := range session.Capabilities {
		out.Capabilities = append(out.Capabilities, agent.Capability(capability))
	}
	if session.CreatedAt != 0 {
		out.CreatedAt = time.UnixMilli(session.CreatedAt)
	}
	if session.UpdatedAt != 0 {
		out.UpdatedAt = time.UnixMilli(session.UpdatedAt)
	}
	return out
}

func (s *Server) handleGetAgentSessionHistory(w http.ResponseWriter, r *http.Request) {
	row, err := s.Store.GetAgentSessionByID(r.Context(), chi.URLParam(r, "id"))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "agent session not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !s.localDevice(row.DeviceID) {
		s.handleDeviceAgentSessionHistory(w, r, row)
		return
	}
	if s.Agents == nil {
		writeError(w, http.StatusServiceUnavailable, "agent session history is unavailable")
		return
	}
	limit, err := parseAgentSessionLimit(r.URL.Query().Get("limit"), 50, worker.MaxAgentHistoryItems)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	cursor, before, tail, err := parseAgentHistoryDirection(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	page, err := s.Agents.ReadSessionHistory(r.Context(), row.AgentID, row.ExternalRef, agent.HistoryQuery{
		Cursor:    cursor,
		Before:    before,
		Tail:      tail,
		Limit:     limit,
		SourceURI: row.SourceURI,
	})
	if err != nil {
		if errors.Is(err, agent.ErrSessionCatalogUnavailable) || errors.Is(err, errors.ErrUnsupported) {
			writeError(w, http.StatusNotImplemented, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, "provider session history unavailable")
		return
	}
	items := make([]agentHistoryItem, 0, len(page.Items))
	for _, item := range page.Items {
		items = append(items, agentHistoryItem{
			AgentID: item.AgentID, ExternalRef: item.ExternalRef,
			MessageID: item.MessageID, Kind: item.Kind, Role: item.Role,
			ToolName: item.ToolName, Text: item.Text,
			OccurredAt: sessionMessageTime(item.OccurredAt), SourceRev: item.SourceRev,
			Truncated: item.Truncated,
		})
	}
	writeJSON(w, http.StatusOK, agentSessionHistoryResponse{
		Items: items, NextCursor: page.NextCursor, PrevCursor: page.PrevCursor, SourceRev: page.SourceRev,
	})
}

func (s *Server) handleDeviceAgentSessionHistory(w http.ResponseWriter, r *http.Request, row store.AgentSession) {
	limit, err := parseAgentSessionLimit(r.URL.Query().Get("limit"), 50, worker.MaxAgentHistoryItems)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	cursor, before, tail, err := parseAgentHistoryDirection(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	sourceURI := row.SourceURI
	if len(sourceURI) > worker.MaxAgentHistorySource {
		sourceURI = ""
	}
	params := worker.AgentHistoryParams{
		Agent:     row.AgentID,
		Ref:       row.ExternalRef,
		Cursor:    cursor,
		Before:    before,
		Tail:      tail,
		Limit:     limit,
		SourceURI: sourceURI,
	}
	if err := params.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var answer worker.AgentHistoryResult
	if err := s.askDeviceQuietly(r.Context(), row.DeviceID, worker.QueryAgentHistory, params, &answer); err != nil {
		writeMachineQueryError(w, err)
		return
	}
	items := make([]agentHistoryItem, 0, len(answer.Items))
	for _, item := range answer.Items {
		items = append(items, agentHistoryItem{
			AgentID: row.AgentID, ExternalRef: row.ExternalRef,
			MessageID: item.MessageID, Kind: item.Kind, Role: item.Role,
			ToolName: item.ToolName, Text: item.Text,
			OccurredAt: item.OccurredAt, SourceRev: item.SourceRev,
			Truncated: item.Truncated,
		})
	}
	writeJSON(w, http.StatusOK, agentSessionHistoryResponse{
		Items: items, NextCursor: answer.NextCursor, PrevCursor: answer.PrevCursor, SourceRev: answer.SourceRev,
		Truncated: answer.Truncated,
	})
}

func (s *Server) handleAttachAgentSession(w http.ResponseWriter, r *http.Request) {
	if s.Agents == nil || s.Engine == nil {
		writeError(w, http.StatusServiceUnavailable, "agent session attach is unavailable")
		return
	}
	// Attach is a claim-and-bind operation. Serialize it inside the daemon so
	// two callers cannot both observe an unlinked source before one binds it.
	s.agentSessionAttachMu.Lock()
	defer s.agentSessionAttachMu.Unlock()
	row, err := s.Store.GetAgentSessionByID(r.Context(), chi.URLParam(r, "id"))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "agent session not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !hasSessionCapability(row.Capabilities, string(agent.CapabilitySessionAttach)) {
		writeError(w, http.StatusConflict, "provider session attach is not supported")
		return
	}
	if row.Linked {
		writeError(w, http.StatusConflict, "agent session is already attached")
		return
	}
	if _, err := s.Agents.GetRunnable(r.Context(), row.AgentID); err != nil {
		writeError(w, http.StatusServiceUnavailable, fmt.Sprintf("agent %q is unavailable", row.AgentID))
		return
	}

	var body agentSessionAttachRequest
	if r.Body != nil {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil &&
			err.Error() != "EOF" {
			writeError(w, http.StatusBadRequest, "invalid json")
			return
		}
	}
	if strings.TrimSpace(body.TaskID) != "" {
		s.handleAttachToExistingTask(w, r, row, body)
		return
	}
	prompt := strings.TrimSpace(body.Prompt)
	if prompt == "" {
		writeError(w, http.StatusBadRequest, "prompt is required when creating a Kin task")
		return
	}
	cwd := strings.TrimSpace(body.Cwd)
	if cwd == "" {
		cwd = row.Cwd
	}
	if cwd == "" {
		writeError(w, http.StatusBadRequest, "cwd is required")
		return
	}
	req := task.CreateRequest{
		Agent:              row.AgentID,
		Cwd:                cwd,
		Prompt:             prompt,
		SessionRef:         row.ExternalRef,
		SessionRefDeviceID: row.DeviceID,
		PermissionMode:     body.PermissionMode,
	}
	if title := strings.TrimSpace(body.Title); title != "" {
		req.Title = &title
	} else if row.Title != "" {
		title := row.Title
		req.Title = &title
	}
	if err := s.validateTaskCreateRequest(r.Context(), req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	created, err := s.Engine.Create(r.Context(), req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	binding, err := s.Store.InsertTaskAgentSession(r.Context(), store.TaskAgentSession{
		TaskID:         created.ID,
		AgentSessionID: row.ID,
		Role:           "host",
		State:          "attached",
	})
	if err != nil {
		if existing, lookupErr := s.activeTaskAgentSession(r.Context(), created.ID, row.ID); lookupErr == nil {
			writeJSON(w, http.StatusCreated, agentSessionAttachResponse{Task: created, Binding: existing})
			return
		}
		_, _ = s.Engine.Cancel(r.Context(), created.ID)
		_ = s.Store.DeleteTask(r.Context(), created.ID)
		writeError(w, http.StatusConflict, "task created but session binding failed")
		return
	}
	writeJSON(w, http.StatusCreated, agentSessionAttachResponse{Task: created, Binding: binding})
}

func (s *Server) handleAttachToExistingTask(w http.ResponseWriter, r *http.Request, row store.AgentSession, body agentSessionAttachRequest) {
	current, err := s.Engine.Get(r.Context(), strings.TrimSpace(body.TaskID))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if current.Agent != row.AgentID {
		writeError(w, http.StatusConflict, "task agent does not match provider session")
		return
	}
	if current.Cwd != "" && row.Cwd != "" && filepath.Clean(current.Cwd) != filepath.Clean(row.Cwd) {
		writeError(w, http.StatusConflict, "task cwd does not match provider session")
		return
	}
	if current.Status == task.StatusQueued || current.Status == task.StatusRunning ||
		current.Status == task.StatusWaitingApproval || current.Status == task.StatusWaitingInput {
		writeError(w, http.StatusConflict, "task is still active")
		return
	}
	if current.SessionRef != nil && strings.TrimSpace(*current.SessionRef) != "" &&
		strings.TrimSpace(*current.SessionRef) != row.ExternalRef {
		writeError(w, http.StatusConflict, "task already has a different native session")
		return
	}
	ref := row.ExternalRef
	attached := store.TaskPatch{SessionRef: &ref, SessionRefDeviceID: &row.DeviceID}
	if err := s.Store.UpdateTask(r.Context(), current.ID, attached); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	previous := store.TaskPatch{ClearSessionRef: true}
	if current.SessionRef != nil {
		prior := strings.TrimSpace(*current.SessionRef)
		previous = store.TaskPatch{SessionRef: &prior, SessionRefDeviceID: current.SessionRefDeviceID}
	}
	binding, err := s.Store.InsertTaskAgentSession(r.Context(), store.TaskAgentSession{
		TaskID:         current.ID,
		AgentSessionID: row.ID,
		Role:           "host",
		State:          "attached",
	})
	if err != nil {
		_ = s.Store.UpdateTask(r.Context(), current.ID, previous)
		writeError(w, http.StatusConflict, "session binding failed")
		return
	}
	attachedTask, err := s.Engine.Get(r.Context(), current.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if strings.TrimSpace(body.Prompt) != "" {
		attachedTask, err = s.Engine.FollowUpWith(r.Context(), attachedTask.ID, task.FollowUpRequest{
			Prompt: strings.TrimSpace(body.Prompt),
		})
		if err != nil {
			_ = s.Store.DetachTaskAgentSessions(r.Context(), current.ID, "attach follow-up failed")
			_ = s.Store.UpdateTask(r.Context(), current.ID, previous)
			writeError(w, http.StatusBadRequest, err.Error())
			return

		}
	}
	writeJSON(w, http.StatusOK, agentSessionAttachResponse{Task: attachedTask, Binding: binding})
}

func (s *Server) activeTaskAgentSession(ctx context.Context, taskID, agentSessionID string) (store.TaskAgentSession, error) {
	bindings, err := s.Store.ListTaskAgentSessions(ctx, taskID)
	if err != nil {
		return store.TaskAgentSession{}, err
	}
	for _, binding := range bindings {
		if binding.AgentSessionID == agentSessionID && binding.State == "attached" {
			return binding, nil
		}
	}
	return store.TaskAgentSession{}, store.ErrNotFound
}

func hasSessionCapability(capabilities []string, want string) bool {
	for _, capability := range capabilities {
		if capability == want {
			return true
		}
	}
	return false
}

func (s *Server) agentSessionResponse(r *http.Request, row store.AgentSession) agentSessionResponse {
	projectID, _ := s.Store.ResolveProjectIDForCwd(r.Context(), row.Cwd)
	label := ""
	if projectID != "" {
		if project, err := s.Store.GetProject(r.Context(), projectID); err == nil {
			label = project.Name
		}
	}
	if label == "" && strings.TrimSpace(row.Cwd) != "" {
		label = filepath.Base(filepath.Clean(row.Cwd))
	}
	return agentSessionResponse{
		ID: row.ID, AgentID: row.AgentID, DeviceID: row.DeviceID,
		ExternalRef: row.ExternalRef, Title: row.Title, Cwd: row.Cwd,
		ProjectID: projectID, ProjectLabel: label,
		Status: row.Status, Capabilities: row.Capabilities,
		SourceCursor: row.SourceCursor, ContentDigest: row.ContentDigest,
		FirstSeenAt: row.FirstSeenAt, LastSeenAt: row.LastSeenAt,
		UpdatedAt: row.UpdatedAt, Linked: row.Linked,
	}
}

func fromAgentSession(session agent.SessionInfo, deviceID string) store.AgentSession {
	caps := make([]string, 0, len(session.Capabilities))
	for _, cap := range session.Capabilities {
		caps = append(caps, string(cap))
	}
	return store.AgentSession{
		DeviceID: strings.TrimSpace(deviceID),
		AgentID:  session.AgentID, ExternalRef: session.ExternalRef,
		SourceURI: session.SourceURI, Title: session.Title, Cwd: session.Cwd,
		Status: session.Status, Capabilities: caps,
		SourceCursor: session.SourceCursor, ContentDigest: session.ContentDigest,
		FirstSeenAt: session.CreatedAt.UnixMilli(),
		LastSeenAt:  session.UpdatedAt.UnixMilli(),
		UpdatedAt:   session.UpdatedAt.UnixMilli(),
	}
}
