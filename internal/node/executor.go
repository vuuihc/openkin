package node

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/fsroot"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

const (
	// DefaultOutboxLimit bounds the bytes a Node holds for its Hub while the connection is gone.
	DefaultOutboxLimit = 8 << 20
	// nodeWriteTimeout bounds one write.
	nodeWriteTimeout = 10 * time.Second
	// The replay bounds remember what was written just before a connection died.
	maxReplayBytes = 256 << 10
	maxReplayTurns = 32
)

// Runners resolves an agent id to something that can run a turn on this machine.
type Runners interface {
	// Runnable returns the adapter for agentID, or an error saying why this machine cannot run it — a reason the Hub can show the user.
	Runnable(ctx context.Context, agentID string) (adapter.Adapter, error)
}

// Executor runs the turns a Hub dispatches to this machine.
type Executor struct {
	Runners Runners
	// Roots are the directories this machine agreed to work in.
	Roots []string
	// AllowYOLO permits a dispatched turn to run with the agent's permission system switched off.
	AllowYOLO bool
	// Attachments brings the files a dispatch refers to onto this machine before the agent starts.
	Attachments *AttachmentFetcher
	// Warn receives problems that have nowhere else to go. Nil means quiet.
	Warn func(format string, args ...any)
	// OutboxLimit is how many bytes of turn traffic may wait for a connection.
	OutboxLimit int

	mu      sync.Mutex
	running map[string]*execution

	sendMu    sync.Mutex
	sendFrame WriteFunc
	// outbox holds frames that could not be written, oldest first, with the
	// turn each belongs to so a reconnect can say what it still has.
	outbox    []queuedFrame
	outboxLen int
	// recent holds the last frames actually written per turn, so a connection
	// that dies mid-write can be retried rather than read as a hole.
	recent    map[string]*recentFrames
	recentSeq []string
	aborted   map[string]bool
	refused   map[string]bool
}

// queuedFrame is one frame waiting for a connection.
type queuedFrame struct {
	turnID string
	frame  worker.Frame
}

// recentFrames is what one turn wrote most recently on the current connection.
type recentFrames struct {
	frames []worker.Frame
	bytes  int
}

type execution struct {
	turnID string
	// ctx is the turn's own lifetime, created when the dispatch was taken off
	// the read loop.
	ctx    context.Context
	cancel context.CancelFunc
}

func (e *Executor) warn(format string, args ...any) {
	if e.Warn != nil {
		e.Warn(format, args...)
	}
}

// Handle is the FrameHandler for a Node's control channel.
func (e *Executor) Handle(ctx context.Context, frame worker.Frame) error {
	switch frame.Kind {
	case "turn.dispatch":
		return e.dispatch(ctx, frame)
	case "turn.cancel":
		cancel, err := Decode[worker.TurnCancel](frame)
		if err != nil {
			return err
		}
		if err := cancel.Validate(); err != nil {
			return err
		}
		return e.cancel(cancel.TurnID, cancel.Reason)
	default:
		return fmt.Errorf("node does not handle frame kind %q", frame.Kind)
	}
}

func (e *Executor) dispatch(ctx context.Context, frame worker.Frame) error {
	dispatch, err := Decode[worker.Dispatch](frame)
	if err != nil {
		return err
	}
	if err := dispatch.Validate(); err != nil {
		return err
	}
	turnCtx, cancel := context.WithCancel(ctx)
	entry := &execution{turnID: dispatch.TurnID, ctx: turnCtx, cancel: cancel}
	if err := e.track(entry); err != nil {
		cancel()
		e.warn("ignoring a second dispatch for turn %s: %v", dispatch.TurnID, err)
		return nil
	}
	go e.run(ctx, entry, dispatch)
	return nil
}

func (e *Executor) run(parent context.Context, entry *execution, dispatch worker.Dispatch) {
	ctx := entry.ctx
	defer entry.cancel()
	defer e.untrack(dispatch.TurnID)

	e.started(parent, dispatch.TurnID)
	if !e.allowedCwd(dispatch.Cwd) {
		e.report(parent, dispatch.TurnID, worker.TurnError,
			fmt.Sprintf("%s is not a directory this machine works in", dispatch.Cwd))
		return
	}
	mode := adapter.NormalizePermissionMode(dispatch.PermissionMode)
	runner, err := e.Runners.Runnable(parent, dispatch.Agent)
	if err != nil {
		e.report(parent, dispatch.TurnID, worker.TurnError, err.Error())
		return
	}
	if adapter.AutoApprovesAll(runner, mode) && !e.AllowYOLO {
		e.report(parent, dispatch.TurnID, worker.TurnError,
			fmt.Sprintf("this machine does not run dispatched turns with approvals bypassed "+
				"(agent %s in mode %s), start it with --allow-yolo to permit that",
				dispatch.Agent, mode))
		return
	}

	prompt := dispatch.Prompt
	if e.Attachments != nil {
		e.Attachments.Sweep()
	}
	if len(dispatch.Attachments) > 0 {
		if e.Attachments == nil {
			e.warn("turn %s: prompt names %d attachments this machine cannot fetch", dispatch.TurnID, len(dispatch.Attachments))
		} else {
			prompt = e.Attachments.Rewrite(ctx, dispatch.TaskID, prompt, dispatch.Attachments)
		}
	}

	// No ProviderCfg, no API keys: this machine runs with its own agent logins,
	// and nothing about them crossed the wire to get here (ADR 0022 D7).
	handle, err := runner.Start(ctx, adapter.TaskSpec{
		ID:             dispatch.TaskID,
		Agent:          dispatch.Agent,
		Cwd:            dispatch.Cwd,
		Prompt:         prompt,
		Model:          dispatch.Model,
		SessionRef:     dispatch.SessionRef,
		PermissionMode: mode,
		Execution:      adapter.ExecutionRef{ID: dispatch.TurnID, Agent: dispatch.Agent, Model: dispatch.Model},
	})
	if err != nil {
		e.report(parent, dispatch.TurnID, worker.TurnError, err.Error())
		return
	}

	seq := 0
	for event := range handle.Events() {
		if seq >= worker.MaxTurnSeq {
			// The Hub refuses frames past its own bound, so continuing would
			// leave it waiting for a sequence that can never arrive.
			e.report(parent, dispatch.TurnID, worker.TurnError,
				fmt.Sprintf("turn produced more than %d events", worker.MaxTurnSeq))
			return
		}
		payload, err := json.Marshal(event)
		if err != nil {
			e.warn("turn %s: encode event after %d: %v", dispatch.TurnID, seq, err)
			continue
		}
		frame, err := worker.NewFrame("turn.event", worker.TurnEvent{
			TurnID: dispatch.TurnID,
			Seq:    seq + 1,
			Event:  payload,
		})
		if err != nil {
			e.warn("turn %s: event after %d does not fit a frame: %v", dispatch.TurnID, seq, err)
			continue
		}
		if err := e.send(ctx, dispatch.TurnID, frame); err != nil {
			e.warn("turn %s: send event %d: %v", dispatch.TurnID, seq+1, err)
			return
		}
		seq++
	}

	status := worker.TurnOK
	if errors.Is(ctx.Err(), context.Canceled) {
		status = worker.TurnCanceled
	}
	e.report(parent, dispatch.TurnID, status, "")
}

// cancel stops a turn this machine is running.
func (e *Executor) cancel(turnID, reason string) error {
	e.mu.Lock()
	entry, ok := e.running[turnID]
	e.mu.Unlock()
	if !ok {
		e.sendMu.Lock()
		e.forgetLocked(turnID)
		e.sendMu.Unlock()
		e.warn("cancel for unknown turn %s: %s", turnID, reason)
		return nil
	}
	entry.cancel()
	e.sendMu.Lock()
	// Re-check the running table under the marker's own lock order (sendMu→mu, the direction every nested path already uses): the run may have...
	e.mu.Lock()
	_, still := e.running[turnID]
	e.mu.Unlock()
	if still {
		e.forgetLocked(turnID)
		e.refuseLocked(turnID)
	} else {
		e.forgetLocked(turnID)
	}
	e.sendMu.Unlock()
	return nil
}

// Stop ends every turn, for shutdown.
func (e *Executor) Stop() {
	e.mu.Lock()
	entries := make([]*execution, 0, len(e.running))
	for _, entry := range e.running {
		entries = append(entries, entry)
	}
	e.mu.Unlock()
	for _, entry := range entries {
		entry.cancel()
	}
}

// started tells the Hub this machine has taken the dispatch.
func (e *Executor) started(ctx context.Context, turnID string) {
	frame, err := worker.NewFrame("turn.started", worker.TurnStarted{TurnID: turnID})
	if err != nil {
		e.warn("turn %s: build started: %v", turnID, err)
		return
	}
	if err := e.send(ctx, turnID, frame); err != nil {
		e.warn("turn %s: send started: %v", turnID, err)
	}
}

func (e *Executor) report(ctx context.Context, turnID, status, message string) {
	frame, err := worker.NewFrame("turn.finish", worker.TurnFinish{
		TurnID: turnID,
		Status: status,
		Error:  message,
	})
	if err != nil {
		e.warn("turn %s: build finish: %v", turnID, err)
		return
	}
	if err := e.send(ctx, turnID, frame); err != nil {
		e.warn("turn %s: send finish: %v", turnID, err)
	}
}

func (e *Executor) send(ctx context.Context, turnID string, frame worker.Frame) error {
	e.sendMu.Lock()
	defer e.sendMu.Unlock()
	return e.sendLocked(ctx, turnID, frame)
}

func (e *Executor) sendLocked(ctx context.Context, turnID string, frame worker.Frame) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if e.aborted[turnID] {
		return nil
	}
	if e.sendFrame == nil {
		e.enqueueLocked(turnID, frame)
		return nil
	}
	writeCtx, cancel := context.WithTimeout(ctx, nodeWriteTimeout)
	err := e.sendFrame(writeCtx, frame)
	cancel()
	if err == nil {
		e.rememberLocked(turnID, frame)
		return nil
	}
	e.enqueueLocked(turnID, frame)
	e.sendFrame = nil
	return nil
}

// SetSender installs the connection's write path.
func (e *Executor) SetSender(send WriteFunc) {
	e.sendMu.Lock()
	defer e.sendMu.Unlock()
	e.sendFrame = send
	if send == nil {
		return
	}
	e.flushLocked()
}

func (e *Executor) flushLocked() {
	ids := e.resumableLocked()
	resume, err := worker.NewFrame("turn.resume", worker.TurnResume{TurnIDs: ids})
	if err != nil {
		e.warn("node: build resume: %v", err)
		return
	}
	if !e.writeLocked(resume) {
		return
	}
	for _, id := range ids {
		entry := e.recent[id]
		if entry == nil {
			continue
		}
		for _, frame := range entry.frames {
			if !e.writeLocked(frame) {
				return
			}
		}
	}
	for len(e.outbox) > 0 {
		queued := e.outbox[0]
		if !e.writeLocked(queued.frame) {
			return
		}
		e.outbox = e.outbox[1:]
		e.outboxLen -= len(queued.frame.Data)
		if queued.frame.Kind == "turn.finish" {
			delete(e.aborted, queued.turnID)
		}
	}
}

func (e *Executor) writeLocked(frame worker.Frame) bool {
	ctx, cancel := context.WithTimeout(context.Background(), nodeWriteTimeout)
	defer cancel()
	if err := e.sendFrame(ctx, frame); err != nil {
		e.sendFrame = nil
		return false
	}
	return true
}

func (e *Executor) resumableLocked() []string {
	seen := make(map[string]bool)
	ids := make([]string, 0, worker.MaxResumeTurns)
	add := func(id string) {
		if id == "" || seen[id] || len(ids) >= worker.MaxResumeTurns {
			return
		}
		seen[id] = true
		ids = append(ids, id)
	}
	e.mu.Lock()
	running := make([]string, 0, len(e.running))
	for id := range e.running {
		running = append(running, id)
	}
	e.mu.Unlock()
	sort.Strings(running)
	for _, id := range running {
		if e.refused[id] {
			continue
		}
		add(id)
	}
	for _, queued := range e.outbox {
		if e.refused[queued.turnID] {
			continue
		}
		add(queued.turnID)
	}
	recent := make([]string, 0, len(e.recent))
	for id := range e.recent {
		recent = append(recent, id)
	}
	sort.Strings(recent)
	for _, id := range recent {
		add(id)
	}
	return ids
}

func (e *Executor) rememberLocked(turnID string, frame worker.Frame) {
	switch frame.Kind {
	case "turn.started", "turn.event", "turn.finish":
	default:
		return
	}
	if e.aborted[turnID] || e.refused[turnID] {
		return
	}
	if e.recent == nil {
		e.recent = make(map[string]*recentFrames)
	}
	entry := e.recent[turnID]
	if entry == nil {
		entry = &recentFrames{}
		e.recent[turnID] = entry
		e.recentSeq = append(e.recentSeq, turnID)
		for len(e.recentSeq) > maxReplayTurns {
			oldest := e.recentSeq[0]
			e.recentSeq = e.recentSeq[1:]
			delete(e.recent, oldest)
		}
	}
	entry.frames = append(entry.frames, frame)
	entry.bytes += len(frame.Data)
	for len(entry.frames) > 1 && entry.bytes > maxReplayBytes {
		entry.bytes -= len(entry.frames[0].Data)
		entry.frames = entry.frames[1:]
	}
}

// enqueueLocked holds one frame until a connection can take it.
func (e *Executor) enqueueLocked(turnID string, frame worker.Frame) {
	if e.refused[turnID] {
		return
	}
	limit := e.OutboxLimit
	if limit <= 0 {
		limit = DefaultOutboxLimit
	}
	if len(e.outbox) > 0 && e.outboxLen+len(frame.Data) > limit {
		e.overflowLocked(limit)
		if e.aborted[turnID] {
			// The frame that would have crossed the limit belongs to a turn the
			// overflow just stopped; it is covered by that turn's finish.
			return
		}
	}
	e.outbox = append(e.outbox, queuedFrame{turnID: turnID, frame: frame})
	e.outboxLen += len(frame.Data)
}

func (e *Executor) overflowLocked(limit int) {
	reason := "the node fell behind while disconnected from the hub"
	ids := make(map[string]bool, len(e.outbox))
	for _, queued := range e.outbox {
		ids[queued.turnID] = true
	}
	e.outbox = nil
	e.outboxLen = 0
	var cancels []context.CancelFunc
	e.mu.Lock()
	for id := range ids {
		// Forget first: it drops the marker along with the frames, and the turn
		// is marked again immediately so its late events stay dropped.
		e.forgetLocked(id)
		e.abortLocked(id)
		if entry, ok := e.running[id]; ok {
			cancels = append(cancels, entry.cancel)
		}
	}
	e.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
	for id := range ids {
		frame, err := worker.NewFrame("turn.finish", worker.TurnFinish{
			TurnID: id, Status: worker.TurnError, Error: reason,
		})
		if err != nil {
			continue
		}
		e.outbox = append(e.outbox, queuedFrame{turnID: id, frame: frame})
		e.outboxLen += len(frame.Data)
	}
	e.warn("node: holding more than %d bytes for the hub; %d turn(s) stopped", limit, len(ids))
}

// abortLocked marks a turn whose held frames were given up on.
func (e *Executor) abortLocked(turnID string) {
	if e.aborted == nil {
		e.aborted = make(map[string]bool)
	}
	e.aborted[turnID] = true
}

func (e *Executor) refuseLocked(turnID string) {
	if e.refused == nil {
		e.refused = make(map[string]bool)
	}
	e.refused[turnID] = true
}

func (e *Executor) forgetLocked(turnID string) {
	delete(e.aborted, turnID)
	delete(e.refused, turnID)
	if _, ok := e.recent[turnID]; ok {
		delete(e.recent, turnID)
		for i, id := range e.recentSeq {
			if id == turnID {
				e.recentSeq = append(e.recentSeq[:i], e.recentSeq[i+1:]...)
				break
			}
		}
	}
	if len(e.outbox) == 0 {
		return
	}
	kept := e.outbox[:0]
	for _, queued := range e.outbox {
		if queued.turnID == turnID {
			e.outboxLen -= len(queued.frame.Data)
			continue
		}
		kept = append(kept, queued)
	}
	e.outbox = kept
}

func (e *Executor) track(entry *execution) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.running == nil {
		e.running = make(map[string]*execution)
	}
	if _, exists := e.running[entry.turnID]; exists {
		return fmt.Errorf("turn %s is already running here", entry.turnID)
	}
	e.running[entry.turnID] = entry
	return nil
}

func (e *Executor) untrack(turnID string) {
	e.mu.Lock()
	delete(e.running, turnID)
	e.mu.Unlock()
	e.sendMu.Lock()
	delete(e.refused, turnID)
	e.sendMu.Unlock()
}

// Running lists the turns this machine is executing.
func (e *Executor) Running() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := make([]string, 0, len(e.running))
	for id := range e.running {
		out = append(out, id)
	}
	return out
}

// Has reports whether this machine is running that turn for its Hub.
func (e *Executor) Has(turnID string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	_, ok := e.running[turnID]
	return ok
}

func (e *Executor) allowedCwd(cwd string) bool {
	roots := rootSet(e.Roots)
	if len(roots) == 0 {
		return false
	}
	// A dispatch with no cwd is the machine's own choice of directory, which is
	// only meaningful when it has declared one.
	if strings.TrimSpace(cwd) == "" {
		return len(roots) == 1
	}
	if !filepath.IsAbs(cwd) {
		return false
	}
	return roots.contains(cwd)
}

// UnresolvedRoots lists declared roots this machine cannot resolve.
func (e *Executor) UnresolvedRoots() []string {
	var out []string
	for _, root := range e.Roots {
		if _, err := fsroot.Resolve(root); err != nil {
			out = append(out, strings.TrimSpace(root))
		}
	}
	return out
}
