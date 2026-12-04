package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

var errNoAnswer = errors.New("the machine did not answer")

// errNoMachineChannel means this Hub cannot ask any machine anything: it has no
// connection table, or nothing wired to keep track of the answers.
var errNoMachineChannel = errors.New("this hub cannot ask machines questions")

var errUnreadableAnswer = errors.New("the machine's answer could not be read")

var errMachineRefused = errors.New("the machine declined to answer")

func (s *Server) handleMachineDirs(w http.ResponseWriter, r *http.Request) {
	params := worker.ListDirsParams{Path: r.URL.Query().Get("path")}
	if err := params.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.askMachineInto(w, r, worker.QueryListDirs, params, &worker.ListDirsResult{})
}

func (s *Server) handleMachineRepoBranches(w http.ResponseWriter, r *http.Request) {
	params := worker.RepoBranchesParams{Repo: r.URL.Query().Get("repo")}
	if err := params.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.askMachineInto(w, r, worker.QueryRepoBranches, params, &worker.RepoBranchesResult{})
}

func (s *Server) handleMachineTask(w http.ResponseWriter, r *http.Request) {
	params := worker.TaskDetailParams{ID: chi.URLParam(r, "id")}
	if err := params.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var answer worker.ConsoleResult
	if err := s.askDeviceQuietly(r.Context(), chi.URLParam(r, "device"), worker.QueryTaskDetail, params, &answer); err != nil {
		writeMachineQueryError(w, err)
		return
	}
	writeConsoleAnswer(w, answer)
}

func (s *Server) handleMachineTaskEvents(w http.ResponseWriter, r *http.Request) {
	params := worker.TaskEventsParams{ID: chi.URLParam(r, "id")}
	if raw := r.URL.Query().Get("since_seq"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "invalid since_seq")
			return
		}
		params.SinceSeq = n
	}
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		params.Limit = n
	}
	if err := params.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var answer worker.ConsoleResult
	if err := s.askDeviceQuietly(r.Context(), chi.URLParam(r, "device"), worker.QueryTaskEvents, params, &answer); err != nil {
		writeMachineQueryError(w, err)
		return
	}
	writeConsoleAnswer(w, answer)
}

func writeConsoleAnswer(w http.ResponseWriter, answer worker.ConsoleResult) {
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
}

func (s *Server) handleMachineRepoPrepare(w http.ResponseWriter, r *http.Request) {
	var params worker.RepoPrepareParams
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&params); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := params.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.askMachineInto(w, r, worker.QueryRepoPrepare, params, &worker.RepoPrepareResult{})
}

func (s *Server) askMachineInto(w http.ResponseWriter, r *http.Request, method string, params any, out any) {
	s.askDeviceInto(w, r, chi.URLParam(r, "device"), method, params, out)
}

// askDeviceInto is askMachineInto for the questions whose device is a parameter
// rather than a path segment.
func (s *Server) askDeviceInto(w http.ResponseWriter, r *http.Request, device, method string, params any, out any) {
	if !s.askDeviceResult(w, r.Context(), device, method, params, out) {
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) askDeviceResult(w http.ResponseWriter, ctx context.Context, device, method string, params any, out any) bool {
	raw, err := json.Marshal(params)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return false
	}
	result, err := s.askMachine(ctx, device, method, raw)
	if err != nil {
		writeMachineQueryError(w, err)
		return false
	}
	if result.Error != "" {
		writeError(w, http.StatusBadRequest, result.Error)
		return false
	}
	if err := result.Into(out); err != nil {
		// An answer that cannot be read is this Hub's bug, not the caller's.
		writeError(w, http.StatusInternalServerError, err.Error())
		return false
	}
	return true
}

type hubMachines struct{ s *Server }

func (m hubMachines) RunsElsewhere(t store.Task) bool {
	return m.s.Engine != nil && m.s.Engine.RunsElsewhere(t)
}

func (m hubMachines) RemoteWorkspaceCwd(ctx context.Context, t store.Task) (string, bool, error) {
	if m.s.Engine == nil {
		return "", false, nil
	}
	return m.s.Engine.RemoteWorkspaceCwd(ctx, t)
}

func (m hubMachines) Ask(ctx context.Context, device, method string, params, out any) error {
	return m.s.askDeviceQuietly(ctx, device, method, params, out)
}

// BindGitHubMachines lets the pull-request service observe sessions that run on another machine, by asking the machine that holds the...
func (s *Server) BindGitHubMachines() {
	if s.GitHub != nil {
		s.GitHub.SetMachines(hubMachines{s})
	}
}

func (s *Server) askDeviceQuietly(ctx context.Context, device, method string, params any, out any) error {
	raw, err := json.Marshal(params)
	if err != nil {
		return fmt.Errorf("encode %s: %w", method, err)
	}
	result, err := s.askMachine(ctx, device, method, raw)
	if err != nil {
		return err
	}
	if result.Error != "" {
		return fmt.Errorf("%w: %s", errMachineRefused, result.Error)
	}
	if err := result.Into(out); err != nil {
		return fmt.Errorf("%w: decode the answer to %s: %v", errUnreadableAnswer, method, err)
	}
	return nil
}

func (s *Server) localDevice(device string) bool {
	device = strings.TrimSpace(device)
	return device == "" || device == "self" || device == strings.TrimSpace(s.DesktopID)
}

func (s *Server) askMachine(ctx context.Context, device, method string, params json.RawMessage) (worker.QueryResult, error) {
	device = strings.TrimSpace(device)

	if s.localDevice(device) {
		if s.LocalMachine == nil {
			return worker.QueryResult{}, fmt.Errorf("%w: this machine does not answer questions about itself", errNoMachineChannel)
		}
		return s.LocalMachine.Ask(ctx, method, params), nil
	}

	if err := ValidateExecutingDevice(ctx, s.Store, s.DesktopID, device); err != nil {
		return worker.QueryResult{}, err
	}
	if s.Nodes == nil || s.Queries == nil {
		return worker.QueryResult{}, errNoMachineChannel
	}
	conn, err := s.Nodes.Get(device)
	if err != nil {
		// Offline is a normal state, not a failure, and it is known now rather
		// than after a timeout.
		return worker.QueryResult{}, fmt.Errorf("%w: %s", node.ErrOffline, device)
	}
	result, err := s.Queries.Ask(ctx, conn, method, params)
	if err != nil {
		return worker.QueryResult{}, fmt.Errorf("%w: %s", errNoAnswer, err)
	}
	return result, nil
}

// writeMachineQueryError maps the ways a machine question can fail onto
// statuses a client can act on.
func writeMachineQueryError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, node.ErrOffline):
		// The machine is away. The phone can say so and let the person pick
		// another one; retrying the same question will not help.
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, errNoAnswer):
		// A question went out and nothing came back in time. That is a gateway
		// timeout, and the caller can try the same machine again.
		writeError(w, http.StatusGatewayTimeout, err.Error())
	case errors.Is(err, errNoMachineChannel):
		// Nothing timed out: this Hub has no way to ask any machine at all. That
		// is a service that is not up rather than a door that did not open.
		writeError(w, http.StatusServiceUnavailable, err.Error())
	case errors.Is(err, errUnreadableAnswer):
		writeError(w, http.StatusInternalServerError, err.Error())
	case errors.Is(err, errMachineRefused):
		writeError(w, http.StatusNotImplemented, err.Error())
	default:
		writeError(w, http.StatusBadRequest, err.Error())
	}
}
