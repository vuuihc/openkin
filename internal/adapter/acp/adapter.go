package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/rpcstdio"
	"github.com/vuuihc/openkin/internal/approvalbridge"
)

const (
	defaultCancelGrace = 3 * time.Second
	// defaultKillGrace is how long after SIGTERM the process group gets SIGKILL.
	defaultKillGrace   = 5 * time.Second
	defaultEventBuffer = 128
)

// Adapter runs an ACP agent as a subprocess and speaks the Agent Client Protocol to it over stdin/stdout.
type Adapter struct {
	Binary   string
	Args     []string
	LookPath func(file string) (string, error)
	// DaemonURL and Token are this machine's own daemon, where the approval inbox lives.
	DaemonURL  string
	Token      string
	TokenFunc  func() string
	HTTPClient *http.Client
	// Version is this daemon's version, reported to the agent as clientInfo.
	Version string
	// Modes maps Kin's permission modes to this agent's own mode ids, in the agent's vocabulary: the agent names its ladder in `session/new`, and this table says which rung means what Kin means.
	Modes map[string]string
	// Unattended marks an agent with no approval channel: it runs tool calls without asking anyone, so no mode can gate it and every turn says so.
	Unattended bool
	// AcceptEditsBypasses marks an agent whose graded rung, in practice, approves every action measured rather than only edits.
	AcceptEditsBypasses bool
	// CancelGrace and KillGrace bound the two stages of stopping a turn that will not stop itself.
	CancelGrace time.Duration
	KillGrace   time.Duration
}

// New returns an adapter for the named ACP binary.
func New(binary string) *Adapter {
	return &Adapter{Binary: binary}
}

var errCanceled = errors.New("the turn was cancelled")

// AutoApprovesAll reports whether a mode leaves every tool call unattended.
func (a *Adapter) AutoApprovesAll(mode string) bool {
	if a.Unattended {
		// No ladder to select: the agent never asks, whatever mode says.
		return true
	}
	switch adapter.NormalizePermissionMode(mode) {
	case adapter.PermissionYOLO:
		return true
	case adapter.PermissionAcceptEdits:
		if a.AcceptEditsBypasses {
			return true
		}
		return strings.TrimSpace(a.Modes[adapter.PermissionAcceptEdits]) == ""
	default:
		return false
	}
}

// Start implements adapter.Adapter.
func (a *Adapter) Start(ctx context.Context, spec adapter.TaskSpec) (adapter.RunHandle, error) {
	if spec.ProviderCfg != nil && strings.TrimSpace(spec.ProviderCfg.Kind) != "" &&
		strings.TrimSpace(spec.ProviderCfg.Kind) != "subscription" {
		return nil, errors.New("ACP agents manage their own authentication; " +
			"Kin does not route provider keys into them")
	}
	bin := strings.TrimSpace(a.Binary)
	if bin == "" {
		return nil, errors.New("no ACP agent binary configured")
	}
	look := a.LookPath
	if look == nil {
		look = exec.LookPath
	}
	path, err := look(bin)
	if err != nil {
		return nil, fmt.Errorf("ACP agent %q not found on PATH: %w", bin, err)
	}

	cmd := exec.CommandContext(ctx, path, a.Args...)
	cmd.Dir = spec.Cwd
	cmd.Env = os.Environ()
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("acp stdin pipe: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("acp stdout pipe: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, fmt.Errorf("acp stderr pipe: %w", err)
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start %s: %w", bin, err)
	}

	runCtx, cancelRun := context.WithCancel(ctx)
	token := a.Token
	if a.TokenFunc != nil {
		if current := strings.TrimSpace(a.TokenFunc()); current != "" {
			token = current
		}
	}
	h := &handle{
		cmd:         cmd,
		stdin:       stdin,
		conn:        rpcstdio.NewConn(stdin, "kin-"),
		ch:          make(chan adapter.Event, defaultEventBuffer),
		done:        make(chan struct{}),
		cancelRun:   cancelRun,
		cancelGrace: durationOr(a.CancelGrace, defaultCancelGrace),
		killGrace:   durationOr(a.KillGrace, defaultKillGrace),
		modes:       a.Modes,
		unattended:  a.Unattended,
	}
	h.bridge = newApprovalBridge(&approvalbridge.Client{
		DaemonURL:  strings.TrimRight(a.DaemonURL, "/"),
		Token:      token,
		HTTPClient: a.HTTPClient,
	}, spec)

	var ioWG sync.WaitGroup
	ioWG.Add(2)
	go func() {
		defer ioWG.Done()
		h.scanStdout(runCtx, stdout, spec)
	}()
	go func() {
		defer ioWG.Done()
		h.scanStderr(stderr)
	}()
	go func() {
		ioWG.Wait()
		waitErr := cmd.Wait()
		cancelRun()
		h.requestWG.Wait()
		h.stateMu.Lock()
		if cmd.ProcessState != nil {
			code := cmd.ProcessState.ExitCode()
			h.exitCode = &code
		}
		h.stateMu.Unlock()
		h.finish(waitErr)
	}()

	clientVersion := a.Version
	if clientVersion == "" {
		clientVersion = clientVersionFallback
	}
	if _, err := h.send(ctx, methodInitialize, initializeParams{
		ProtocolVersion:    protocolVersion,
		ClientCapabilities: clientCapabilities{Session: sessionCapabilities{Compaction: true}},
		ClientInfo:         implementation{Name: clientName, Version: clientVersion},
	}); err != nil {
		h.stopProcess()
		return nil, fmt.Errorf("initialize %s: %w", bin, err)
	}
	return h, nil
}

type handle struct {
	cmd         *exec.Cmd
	stdin       io.WriteCloser
	conn        *rpcstdio.Conn
	ch          chan adapter.Event
	done        chan struct{}
	cancelRun   context.CancelFunc
	cancelGrace time.Duration
	killGrace   time.Duration
	bridge      *approvalBridge
	// modes is Kin's permission mode → this agent's mode id. Read-only after
	// construction.
	modes      map[string]string
	unattended bool

	requestWG sync.WaitGroup

	stateMu       sync.Mutex
	canceled      bool
	sawResult     bool
	reportedError bool
	// eventsClosed is set once the run is over and its channel is about to close,
	// so a late diagnostic drops itself instead of panicking on a closed channel.
	eventsClosed bool
	replaying    bool
	// replayed counts what came back during a load, so a load that replays
	// nothing is visible in the transcript rather than silently trusted.
	replayed          int
	sessionID         string
	canLoad           bool
	exitCode          *int
	session           sessionResult
	modeConfigPending bool

	cancelOnce    sync.Once
	closeOnce     sync.Once
	terminateOnce sync.Once
}

func (h *handle) Events() <-chan adapter.Event { return h.ch }

// ExitCode returns the agent's exit code once Events is closed.
func (h *handle) ExitCode() *int {
	h.stateMu.Lock()
	defer h.stateMu.Unlock()
	return h.exitCode
}

// Cancel stops the turn.
func (h *handle) Cancel() error {
	h.cancelOnce.Do(func() {
		h.stateMu.Lock()
		h.canceled = true
		sessionID := h.sessionID
		h.stateMu.Unlock()

		if sessionID != "" {
			if err := h.write(notificationEnvelope(methodSessionCancel,
				map[string]any{"sessionId": sessionID})); err != nil {
				h.warn("session/cancel: %v", err)
			}
		}
		h.cancelRun()
		h.scheduleTermination(h.cancelGrace)
	})
	return nil
}

// scanStdout is the protocol's read loop: every message the agent sends arrives
// here, and which of the three JSON-RPC shapes it is decides what happens next.
func (h *handle) scanStdout(ctx context.Context, r io.Reader, spec adapter.TaskSpec) {
	scanner := rpcstdio.Scanner(r)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.TrimSpace(line) == "" {
			continue
		}
		var env envelope
		if err := json.Unmarshal([]byte(line), &env); err != nil {
			h.emit(rawOutput(line))
			continue
		}
		switch {
		case env.isRequest():
			h.handleAgentRequest(ctx, env)
		case env.Method != "":
			h.handleNotification(env)
		default:
			h.handleResponse(env, spec)
		}
	}
	if err := scanner.Err(); err != nil {
		h.stopWithError("read ACP agent stdout: " + err.Error())
	}
}

func (h *handle) scanStderr(r io.Reader) {
	scanner := rpcstdio.Scanner(r)
	for scanner.Scan() {
		if line := scanner.Text(); strings.TrimSpace(line) != "" {
			h.emit(adapter.Event{
				Type:    "raw_output",
				Payload: mustMarshal(map[string]string{"line": line, "stream": "stderr"}),
			})
		}
	}
	if err := scanner.Err(); err != nil {
		h.stopWithError("read ACP agent stderr: " + err.Error())
	}
}

// handleNotification is the streaming path: `session/update` is where a turn's
// output arrives.
func (h *handle) handleNotification(env envelope) {
	if env.Method != methodSessionUpdate {
		h.emit(rawOutput(string(mustMarshal(env))))
		return
	}
	var note sessionNotification
	if err := json.Unmarshal(env.Params, &note); err != nil {
		h.emit(rawOutput(string(env.Params)))
		return
	}
	h.stateMu.Lock()
	replaying := h.replaying
	if replaying {
		h.replayed++
	}
	h.stateMu.Unlock()
	if replaying {
		// A load's replay: the transcript already has this.
		return
	}
	for _, event := range mapUpdate(note.Update) {
		h.noteEvent(event)
		h.emit(event)
	}
}

// handleAgentRequest answers a request from the agent. Today that is exactly
// one method, the permission question.
func (h *handle) handleAgentRequest(ctx context.Context, env envelope) {
	h.requestWG.Add(1)
	go func() {
		defer h.requestWG.Done()
		var response envelope
		switch env.Method {
		case methodRequestPerm:
			var request permissionRequest
			if err := json.Unmarshal(env.Params, &request); err != nil {
				response = errorEnvelope(env.ID, methodInvalidParams, "unreadable permission request")
				break
			}
			outcome, recorded := h.bridge.requestPermission(ctx, request)
			if !recorded {
				h.emit(permissionNotice(request, outcome))
			}
			response = responseEnvelope(env.ID, outcome)
		default:
			response = errorEnvelope(env.ID, methodMethodNotFound, "method not found")
		}
		if err := h.write(response); err != nil {
			h.warn("%s response: %v", env.Method, err)
		}
	}()
}

// handleResponse advances the turn: every step of a session is the answer to
// the request before it.
func (h *handle) handleResponse(env envelope, spec adapter.TaskSpec) {
	if h.isCanceled() {
		return
	}
	method := h.conn.Take(env.idString())
	if method == "" {
		// Not an answer to anything Kin asked: a duplicate, or an id the agent
		// chose for itself.
		h.emit(rawOutput(string(mustMarshal(env))))
		return
	}
	if env.Error != nil {
		mode := adapter.NormalizePermissionMode(spec.PermissionMode)
		switch method {
		case methodSessionSetMode:
			h.stopWithError(fmt.Sprintf(
				"the %q mode is not applied: the agent refused its %q rung (%s)",
				mode, strings.TrimSpace(h.modes[mode]), env.Error.Error()))
			return
		case methodSetConfigOption:
			h.stateMu.Lock()
			modePending := h.modeConfigPending
			h.modeConfigPending = false
			h.stateMu.Unlock()
			if modePending {
				h.stopWithError(fmt.Sprintf(
					"the %q mode is not applied: the agent refused its %q rung (%s)",
					mode, strings.TrimSpace(h.modes[mode]), env.Error.Error()))
				return
			}
		}
		h.stopWithError(fmt.Sprintf("%s failed: %s", method, env.Error.Error()))
		return
	}

	switch method {
	case methodInitialize:
		var result initializeResult
		if err := json.Unmarshal(env.Result, &result); err != nil {
			h.stopWithError("decode initialize result: " + err.Error())
			return
		}
		// The protocol refuses a version it does not speak instead of
		// negotiating down; so does Kin, and it says which side is which.
		if result.ProtocolVersion != protocolVersion {
			h.stopWithError(fmt.Sprintf(
				"the agent speaks ACP version %d and Kin speaks %d",
				result.ProtocolVersion, protocolVersion))
			return
		}
		if result.AgentCapabilities.LoadSession {
			h.stateMu.Lock()
			h.canLoad = true
			h.stateMu.Unlock()
		}
		h.startSession(spec)

	case methodSessionNew, methodSessionLoad:
		var result sessionResult
		if err := json.Unmarshal(env.Result, &result); err != nil {
			h.stopWithError("decode " + method + " result: " + err.Error())
			return
		}
		if strings.TrimSpace(result.SessionID) == "" {
			h.stopWithError(method + " returned no session id")
			return
		}
		h.stateMu.Lock()
		replayed := h.replayed
		h.stateMu.Unlock()
		h.stateMu.Lock()
		h.sessionID = result.SessionID
		h.session = result
		h.replaying = false
		h.stateMu.Unlock()

		ref := result.SessionID
		if method == methodSessionLoad {
			ref = firstNonEmpty(spec.SessionRef, result.SessionID)
			if replayed == 0 {
				h.emit(noticeEvent("session loaded without replay",
					"the agent did not replay the conversation it loaded; "+
						"the next turn may not have the earlier context"))
			}
		}
		h.emit(startedEvent(ref, spec.Model))
		h.applyMode(spec, result)

	case methodSessionSetMode:
		h.applyModel(spec)

	case methodSetConfigOption:
		h.stateMu.Lock()
		modePending := h.modeConfigPending
		h.modeConfigPending = false
		h.stateMu.Unlock()
		if modePending {
			h.applyModel(spec)
			break
		}
		h.sendPrompt(spec)

	case methodSessionPrompt:
		var result promptResult
		if err := json.Unmarshal(env.Result, &result); err != nil {
			h.stopWithError("decode session/prompt result: " + err.Error())
			return
		}
		h.finishTurn(result)
	}
}

// startSession opens the session this turn runs in: the task's own session when
// there is one and the agent can load it, a new one otherwise.
func (h *handle) startSession(spec adapter.TaskSpec) {
	if h.unattended {
		h.emit(adapter.Event{Type: "notice", Payload: mustMarshal(map[string]any{
			"severity": "warning",
			"title":    "agent does not ask",
			"message": "this agent has no approval channel and runs its tool calls " +
				"without asking; nothing in this turn will wait for a person",
		})})
	}
	if ref := strings.TrimSpace(spec.SessionRef); ref != "" {
		if h.loadsSessions() {
			h.stateMu.Lock()
			h.replaying = true
			h.replayed = 0
			h.stateMu.Unlock()
			if _, err := h.send(context.Background(), methodSessionLoad, loadSessionParams{
				SessionID:  ref,
				Cwd:        spec.Cwd,
				McpServers: []any{},
			}); err != nil {
				h.failWrite(methodSessionLoad, err)
			}
			return
		}
		h.emit(noticeEvent("session not reloaded",
			"this agent cannot reopen an earlier session, so the turn starts a new one "+
				"and the earlier context is not available to it"))
	}
	if _, err := h.send(context.Background(), methodSessionNew, newSessionParams{
		Cwd:        spec.Cwd,
		McpServers: []any{},
	}); err != nil {
		h.failWrite(methodSessionNew, err)
	}
}

func (h *handle) applyMode(spec adapter.TaskSpec, session sessionResult) {
	if h.unattended {
		// Already said out loud at session start; a second notice per mode would
		// repeat the same fact in different words.
		h.applyModel(spec)
		return
	}
	mode := adapter.NormalizePermissionMode(spec.PermissionMode)
	target := strings.TrimSpace(h.modes[mode])
	if target == "" {
		if mode != adapter.PermissionDefault {
			h.emit(modeNotAppliedNotice(mode, session))
		}
		h.applyModel(spec)
		return
	}
	switch {
	case session.modeOffered(target):
		if _, err := h.send(context.Background(), methodSessionSetMode, setModeParams{
			SessionID: session.SessionID,
			ModeID:    target,
		}); err != nil {
			h.failWrite(methodSessionSetMode, err)
		}
	case session.configOffers(session.modeConfigID(), target):
		h.stateMu.Lock()
		h.modeConfigPending = true
		h.stateMu.Unlock()
		if _, err := h.send(context.Background(), methodSetConfigOption, setConfigOptionParams{
			SessionID: session.SessionID,
			ConfigID:  session.modeConfigID(),
			Value:     target,
		}); err != nil {
			h.stateMu.Lock()
			h.modeConfigPending = false
			h.stateMu.Unlock()
			h.failWrite(methodSetConfigOption, err)
		}
	default:
		if session.publishesModes() {
			h.stopWithError(fmt.Sprintf(
				"the %q mode is not applied: Kin maps it to this agent's mode %q, which it did "+
					"not offer (%s); refusing to run on a mode Kin cannot place",
				mode, target, session.modeChoicesText()))
			return
		}
		h.emit(modeNotOfferedNotice(mode, target, session))
		h.applyModel(spec)
	}
}

// modeNotAppliedNotice says Kin's mode has no rung on this agent at all.
func modeNotAppliedNotice(mode string, session sessionResult) adapter.Event {
	return adapter.Event{Type: "notice", Payload: mustMarshal(map[string]any{
		"severity": "warning",
		"title":    "permission mode not applied",
		"message": fmt.Sprintf(
			"the %q mode is not applied: Kin has no mapping to this agent's own modes (%s), "+
				"so the agent runs on the mode it chose; if it asks, the question still goes "+
				"to the approval inbox",
			mode, session.modeChoicesText()),
		"mode": mode,
	})}
}

func modeNotOfferedNotice(mode, target string, session sessionResult) adapter.Event {
	return adapter.Event{Type: "notice", Payload: mustMarshal(map[string]any{
		"severity": "warning",
		"title":    "permission mode not applied",
		"message": fmt.Sprintf(
			"the %q mode is not applied: Kin maps it to the agent's mode %q, but this agent "+
				"publishes no mode ladder (%s), so Kin cannot select it; the agent runs on the "+
				"mode it chose, and anything it asks goes to the approval inbox",
			mode, target, session.modeChoicesText()),
		"mode": mode,
	})}
}

func (h *handle) applyModel(spec adapter.TaskSpec) {
	h.stateMu.Lock()
	session := h.session
	h.stateMu.Unlock()

	model := strings.TrimSpace(spec.Model)
	if model == "" {
		h.sendPrompt(spec)
		return
	}
	configID := session.modelConfigID()
	switch {
	case configID == "":
		h.stopWithError(fmt.Sprintf(
			"this agent does not offer a model setting, so the turn cannot run on %q", model))
	case !session.modelOffered(model):
		h.stopWithError(fmt.Sprintf("this agent does not offer the model %q", model))
	default:
		if _, err := h.send(context.Background(), methodSetConfigOption, setConfigOptionParams{
			SessionID: session.SessionID,
			ConfigID:  configID,
			Value:     model,
		}); err != nil {
			h.failWrite(methodSetConfigOption, err)
		}
	}
}

func (h *handle) sendPrompt(spec adapter.TaskSpec) {
	h.stateMu.Lock()
	sessionID := h.sessionID
	h.stateMu.Unlock()
	if _, err := h.send(context.Background(), methodSessionPrompt, promptParams{
		SessionID: sessionID,
		Prompt:    []map[string]any{{"type": "text", "text": spec.Prompt}},
	}); err != nil {
		h.failWrite(methodSessionPrompt, err)
	}
}

// finishTurn records why the agent stopped. The response to `session/prompt` is
// the end of the turn, so this is where the result event comes from.
func (h *handle) finishTurn(result promptResult) {
	isError := result.StopReason == stopRefusal || result.StopReason == stopCancelled
	payload := map[string]any{
		"is_error":    isError,
		"stop_reason": result.StopReason,
	}
	switch result.StopReason {
	case stopRefusal:
		payload["error"] = "the agent refused to continue"
	case stopCancelled:
		payload["error"] = "the agent stopped the turn before answering"
	}
	if notice := reportedUsageNotice(result.Usage); notice != nil {
		h.emit(adapter.Event{Type: "notice", Payload: mustMarshal(notice)})
	}
	event := adapter.Event{Type: "result", Payload: mustMarshal(payload)}
	h.noteEvent(event)
	h.emit(event)

	h.closeInput()
	h.scheduleTermination(h.killGrace)
}

// write sends one message to the agent.
func (h *handle) write(env envelope) error {
	data, err := json.Marshal(env)
	if err != nil {
		return err
	}
	return h.conn.Write(data)
}

func (h *handle) send(_ context.Context, method string, params any) (string, error) {
	if h.isCanceled() {
		return "", errCanceled
	}
	id := h.conn.RequestID(method)
	env := requestEnvelope(id, method, params)
	data, err := json.Marshal(env)
	if err != nil {
		h.conn.Forget(id)
		return "", err
	}
	if err := h.conn.Write(data); err != nil {
		h.conn.Forget(id)
		return "", err
	}
	return id, nil
}

func (h *handle) failWrite(method string, err error) {
	if h.isCanceled() {
		return
	}
	h.stopWithError(fmt.Sprintf("send %s: %v", method, err))
}

func (h *handle) stopWithError(message string) {
	h.noteError()
	h.emit(errorEvent(message))
	if h.cancelRun != nil {
		h.cancelRun()
	}
	h.closeInput()
	h.scheduleTermination(h.cancelGrace)
}

// stopProcess ends a process whose protocol never started.
func (h *handle) stopProcess() {
	h.closeInput()
	if h.cmd != nil && h.cmd.Process != nil {
		_ = syscall.Kill(-h.cmd.Process.Pid, syscall.SIGKILL)
	}
}

func (h *handle) isCanceled() bool {
	h.stateMu.Lock()
	defer h.stateMu.Unlock()
	return h.canceled
}

func (h *handle) loadsSessions() bool {
	h.stateMu.Lock()
	defer h.stateMu.Unlock()
	return h.canLoad
}

func (h *handle) closeInput() {
	h.closeOnce.Do(func() {
		_ = h.stdin.Close()
	})
}

func (h *handle) scheduleTermination(grace time.Duration) {
	h.terminateOnce.Do(func() {
		go func() {
			timer := time.NewTimer(grace)
			defer timer.Stop()
			select {
			case <-h.done:
				return
			case <-timer.C:
			}
			if h.cmd != nil && h.cmd.Process != nil {
				_ = syscall.Kill(-h.cmd.Process.Pid, syscall.SIGTERM)
			}
			timer.Reset(h.killGrace)
			select {
			case <-h.done:
				return
			case <-timer.C:
			}
			if h.cmd != nil && h.cmd.Process != nil {
				_ = syscall.Kill(-h.cmd.Process.Pid, syscall.SIGKILL)
			}
		}()
	})
}

func (h *handle) noteEvent(event adapter.Event) {
	h.stateMu.Lock()
	defer h.stateMu.Unlock()
	if event.Type == "result" {
		h.sawResult = true
	}
	if event.Type == "error" {
		h.reportedError = true
	}
}

func (h *handle) noteError() {
	h.stateMu.Lock()
	h.reportedError = true
	h.stateMu.Unlock()
}

func (h *handle) emit(event adapter.Event) {
	h.stateMu.Lock()
	closed := h.eventsClosed
	h.stateMu.Unlock()
	if closed {
		return
	}
	defer func() { _ = recover() }()
	select {
	case <-h.done:
	case h.ch <- event:
	}
}

func (h *handle) warn(format string, args ...any) {
	h.emit(noticeEvent("acp", fmt.Sprintf(format, args...)))
}

func (h *handle) finish(waitErr error) {
	h.stateMu.Lock()
	canceled := h.canceled
	sawResult := h.sawResult
	reportedError := h.reportedError
	h.stateMu.Unlock()

	if !canceled && !sawResult && !reportedError {
		message := "the ACP agent exited without answering the prompt"
		if waitErr != nil {
			message = "the ACP agent exited: " + waitErr.Error()
		}
		h.emit(errorEvent(message))
	}
	// Marked before the close, and after the last event this run has to say: an
	// emitter that has not looked yet must not find the channel closed under it.
	h.stateMu.Lock()
	h.eventsClosed = true
	h.stateMu.Unlock()
	close(h.done)
	close(h.ch)
}

func startedEvent(sessionRef, model string) adapter.Event {
	return adapter.Event{Type: "task_started", Payload: mustMarshal(adapter.StartedPayload{
		SessionRef: sessionRef,
		Model:      model,
	})}
}

func errorEvent(message string) adapter.Event {
	return adapter.Event{Type: "error", Payload: mustMarshal(map[string]string{"message": message})}
}

func noticeEvent(title, message string) adapter.Event {
	return adapter.Event{Type: "notice", Payload: mustMarshal(map[string]any{
		"severity": "warning",
		"title":    title,
		"message":  message,
	})}
}

func permissionNotice(request permissionRequest, outcome permissionResponse) adapter.Event {
	var call toolCall
	_ = json.Unmarshal(request.ToolCall, &call)
	answer := outcome.Outcome.Outcome
	if option := strings.TrimSpace(outcome.Outcome.OptionID); option != "" {
		answer = option
	}
	return noticeEvent("permission", fmt.Sprintf(
		"the agent asked to use %s and was told %s", toolName(call), answer,
	))
}

func rawOutput(line string) adapter.Event {
	return adapter.Event{
		Type:    "raw_output",
		Payload: mustMarshal(map[string]string{"line": line, "stream": rawOutputStreamName}),
	}
}

func durationOr(value, fallback time.Duration) time.Duration {
	if value > 0 {
		return value
	}
	return fallback
}

var _ adapter.Adapter = (*Adapter)(nil)
