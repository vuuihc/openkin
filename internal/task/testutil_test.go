package task

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/provider"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func intPtr(v int) *int { return &v }

func mustJSON(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

func releaseOnce(ch chan struct{}) func() {
	var once sync.Once
	return func() { once.Do(func() { close(ch) }) }
}

func openTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func openMemStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func testEngine(t *testing.T, max int, ad adapter.Adapter) (*Engine, *store.Store) {
	t.Helper()
	return testEngineWithAdapters(t, max, map[string]adapter.Adapter{"claude-code": ad})
}

func testEngineWithAdapters(t *testing.T, max int, ads map[string]adapter.Adapter) (*Engine, *store.Store) {
	t.Helper()
	st := openTestStore(t)
	e := NewEngineFromAdapters(st, ads, NewBus(), max)
	t.Cleanup(e.Close)
	if err := e.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	return e, st
}

func lazyEngine(t *testing.T, ws WorkspaceRuntime) (*Engine, *fakeAdapter) {
	t.Helper()
	ad := &fakeAdapter{events: successEvents()}
	st := openTestStore(t)
	reg := agent.MustRegistry(agent.Entry{
		ID: "claude-code", Name: "Claude Code", Kind: agent.KindCLI,
		Caps:   []agent.Capability{agent.CapabilityRun, agent.CapabilityLazyWorkspace},
		Runner: ad, LazyWorkspace: func(context.Context) agent.LazyWorkspaceSupport { return agent.LazyWorkspaceSupport{Supported: true} },
	})
	e := NewEngine(st, reg, NewBus(), 1)
	e.SetWorkspaceRuntime(ws)
	t.Cleanup(e.Close)
	if err := e.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	return e, ad
}

func newConfiguredTestEngine(t *testing.T, st *store.Store) *Engine {
	t.Helper()
	reg := agent.MustRegistry(agent.Entry{
		ID: "claude-code", Name: "Claude Code", Runner: &fakeAdapter{events: successEvents()},
		Status: func(context.Context) agent.Status { return agent.Status{Installed: true, Available: true} },
	})
	engine, err := NewConfiguredEngine(EngineConfig{
		Store: st, Agents: reg, Workspace: &fakeWorkspaceRuntime{},
		DefaultPreference:     func(context.Context) (string, error) { return "claude-code", nil },
		ProviderEntryResolver: func(context.Context, string) (adapter.ProviderConfig, error) { return adapter.ProviderConfig{}, nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(engine.Close)
	return engine
}

func managedTranscriptEngine(t *testing.T, hooks agent.SessionHooks) (*Engine, *store.Store, *fakeAdapter) {
	t.Helper()
	st := openTestStore(t)
	ad := &fakeAdapter{events: successEvents()}
	reg := agent.MustRegistry(agent.Entry{
		ID: "kin", Name: "Kin", Kind: agent.KindCLI,
		Caps: []agent.Capability{agent.CapabilityRun, agent.CapabilityResume}, Runner: ad, Sessions: hooks,
	})
	e := NewEngine(st, reg, NewBus(), 1)
	t.Cleanup(e.Close)
	if err := e.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	return e, st, ad
}

func mustCreate(t *testing.T, e *Engine, req CreateRequest) store.Task {
	t.Helper()
	if req.Agent == "" {
		req.Agent = "claude-code"
	}
	if req.Cwd == "" {
		req.Cwd = "/tmp"
	}
	tk, err := e.Create(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	return tk
}

func mustFollowUp(t *testing.T, e *Engine, id, prompt string) store.Task {
	t.Helper()
	tk, err := e.FollowUp(context.Background(), id, prompt)
	if err != nil {
		t.Fatal(err)
	}
	return tk
}

func mustFollowUpWith(t *testing.T, e *Engine, id string, req FollowUpRequest) store.Task {
	t.Helper()
	tk, err := e.FollowUpWith(context.Background(), id, req)
	if err != nil {
		t.Fatal(err)
	}
	return tk
}

func mustCancel(t *testing.T, e *Engine, id string) store.Task {
	t.Helper()
	tk, err := e.Cancel(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	return tk
}

func insertTask(t *testing.T, st *store.Store, tk store.Task) {
	t.Helper()
	if tk.Title == "" {
		tk.Title = "t"
	}
	if tk.Agent == "" {
		tk.Agent = "claude-code"
	}
	if tk.Cwd == "" {
		tk.Cwd = "/tmp"
	}
	if tk.Prompt == "" {
		tk.Prompt = "p"
	}
	if tk.Status == "" {
		tk.Status = StatusQueued
	}
	if tk.CreatedAt == 0 {
		tk.CreatedAt = store.NowMilli()
	}
	if err := st.InsertTask(context.Background(), tk); err != nil {
		t.Fatal(err)
	}
}

func yoloLazyTask(id, cwd string) store.Task {
	return store.Task{
		ID: id, Title: "yolo", Agent: "claude-code", Cwd: cwd, Prompt: "fix it",
		Status: StatusQueued, CreatedAt: store.NowMilli(), PermissionMode: adapter.PermissionYOLO,
		WorkspaceMode: string(workspace.ResolvedWorktree), WorkspacePolicy: string(store.WorkspacePolicyAuto),
		WorkspaceSourceRoot: cwd, WorkspaceRoot: cwd, ExecutionCwd: cwd, WorkspaceScope: ".",
	}
}

func releaseTaskWorkspace(t *testing.T, st *store.Store, taskID string) store.WorkspaceGeneration {
	t.Helper()
	ctx := context.Background()
	ws, err := st.GetCurrentWorkspace(ctx, taskID)
	if err != nil {
		t.Fatal(err)
	}
	for _, tr := range [][2]store.WorkspaceState{
		{store.WorkspaceActive, store.WorkspaceIntegrated},
		{store.WorkspaceIntegrated, store.WorkspaceReleased},
	} {
		if _, _, err := st.ApplyWorkspaceTransition(ctx, store.WorkspaceTransition{
			WorkspaceID: ws.ID, TaskID: taskID, FromStates: []store.WorkspaceState{tr[0]}, ToState: tr[1],
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.RemoveAll(ws.PhysicalRoot); err != nil {
		t.Fatal(err)
	}
	return ws
}

func waitCond(t *testing.T, timeout time.Duration, msg string, fn func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if fn() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !fn() {
		t.Fatal(msg)
	}
}

func waitStatus(t *testing.T, e *Engine, id, want string, timeout time.Duration) store.Task {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if tk, err := e.Get(context.Background(), id); err == nil && tk.Status == want {
			return tk
		}
		time.Sleep(5 * time.Millisecond)
	}
	tk, _ := e.Get(context.Background(), id)
	events, _ := e.store.ListEvents(context.Background(), id, 0)
	t.Fatalf("timeout waiting for status %s, got %s; events=%+v", want, tk.Status, events)
	return tk
}

func waitActiveRun(t *testing.T, e *Engine, id string) string {
	t.Helper()
	var execID string
	waitCond(t, 5*time.Second, "no run is active", func() bool {
		e.mu.Lock()
		execID = e.activeRuns[id]
		e.mu.Unlock()
		return execID != ""
	})
	return execID
}

func waitHandle(t *testing.T, e *Engine, taskID string, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		e.mu.Lock()
		_, registered := e.handles[taskID]
		active := e.activeRuns[taskID]
		e.mu.Unlock()
		if registered {
			return
		}
		if active == "" {
			t.Fatalf("task %s has no active run", taskID)
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatal("the run never registered a handle")
}

func waitForStarts(t *testing.T, ad *fakeAdapter, want int, timeout time.Duration) []adapter.TaskSpec {
	t.Helper()
	var specs []adapter.TaskSpec
	waitCond(t, timeout, "timed out waiting for adapter starts", func() bool {
		specs = ad.startedSpecs()
		return len(specs) >= want
	})
	return specs
}

func waitWorkerStep(t *testing.T, st *store.Store, taskID, agentID, status string, timeout time.Duration) store.WorkerStep {
	t.Helper()
	var found store.WorkerStep
	waitCond(t, timeout, "worker step "+agentID+" did not reach "+status, func() bool {
		steps, err := st.ListWorkerSteps(context.Background(), taskID, "")
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range steps {
			if s.Agent == agentID && s.Status == status {
				found = s
				return true
			}
		}
		return false
	})
	return found
}

func listEvents(t *testing.T, st *store.Store, taskID string) []store.Event {
	t.Helper()
	evs, err := st.ListEvents(context.Background(), taskID, 0)
	if err != nil {
		t.Fatal(err)
	}
	return evs
}

func firstUserSeq(t *testing.T, st *store.Store, taskID string) int {
	t.Helper()
	for _, ev := range listEvents(t, st, taskID) {
		var m map[string]any
		if ev.Type == "message" && json.Unmarshal(ev.Payload, &m) == nil && (m["role"] == "user" || m["speaker"] == "user") {
			return ev.Seq
		}
	}
	t.Fatal("no user event")
	return 0
}

func userEventsNaming(t *testing.T, st *store.Store, taskID, needle string) int {
	t.Helper()
	n := 0
	for _, ev := range listEvents(t, st, taskID) {
		var m map[string]any
		if ev.Type == "message" && strings.Contains(string(ev.Payload), needle) &&
			json.Unmarshal(ev.Payload, &m) == nil && (m["role"] == "user" || m["speaker"] == "user") {
			n++
		}
	}
	return n
}

func reportsNaming(t *testing.T, st *store.Store, taskID string, sinceSeq int, needle string) int {
	t.Helper()
	evs, err := st.ListEvents(context.Background(), taskID, sinceSeq)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, ev := range evs {
		var m map[string]any
		if ev.Type == "error" && json.Unmarshal(ev.Payload, &m) == nil {
			if msg, _ := m["message"].(string); strings.Contains(msg, needle) {
				n++
			}
		}
	}
	return n
}

func noticesIn(t *testing.T, st *store.Store, taskID string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, ev := range listEvents(t, st, taskID) {
		if ev.Type != "notice" {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal(ev.Payload, &m); err != nil {
			t.Fatalf("notice payload: %v", err)
		}
		out = append(out, m)
	}
	return out
}

func eventTypes(evs []store.Event) []string {
	out := make([]string, len(evs))
	for i, ev := range evs {
		out[i] = ev.Type
	}
	return out
}

func successEvents() []adapter.Event {
	return []adapter.Event{
		{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1","subtype":"init"}`)},
		{Type: "message", Payload: json.RawMessage(`{"role":"assistant","content":[{"type":"text","text":"hi"}],"partial":false}`)},
		{Type: "result", Payload: json.RawMessage(`{"cost_usd":0.01,"total_cost_usd":0.01,"tokens_in":10,"tokens_out":5,"is_error":false}`)},
	}
}

func liveRunEvents() []adapter.Event { return successEvents()[:2] }

func longRunningAdapter() *fakeAdapter {
	return &fakeAdapter{
		events: []adapter.Event{{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1","subtype":"init"}`)}},
		runFor: 30 * time.Second,
	}
}

func overlappingRunAdapter(firstRelease, firstResult, secondRelease chan struct{}) *fakeAdapter {
	return &fakeAdapter{startFn: func(_ context.Context, _ adapter.TaskSpec, idx int) (adapter.RunHandle, error) {
		release, hold, text := firstRelease, firstResult, "old-late-result"
		if idx > 0 {
			release, hold, text = secondRelease, nil, "new-result"
		}
		ch := make(chan adapter.Event, 4)
		go func() {
			defer close(ch)
			ch <- adapter.Event{Type: "task_started", Payload: json.RawMessage(`{"session_id":"overlap"}`)}
			<-release
			ch <- adapter.Event{Type: "message", Payload: mustJSON(map[string]any{
				"role": "assistant", "content": []map[string]string{{"type": "text", "text": text}},
			})}
			if hold != nil {
				<-hold
			}
			ch <- adapter.Event{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)}
		}()
		return &fakeHandle{ch: ch, noCancel: true}, nil
	}}
}

type fakeHandle struct {
	ch       chan adapter.Event
	cancelCh chan struct{}
	canceled bool
	noCancel bool
	mu       sync.Mutex
}

func (h *fakeHandle) Events() <-chan adapter.Event { return h.ch }
func (h *fakeHandle) Cancel() error {
	if h.noCancel {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.canceled {
		h.canceled = true
		close(h.cancelCh)
	}
	return nil
}

type fakeAdapter struct {
	mu       sync.Mutex
	started  int
	runFor   time.Duration
	events   []adapter.Event
	batches  [][]adapter.Event
	gate     chan struct{}
	lastSpec adapter.TaskSpec
	specs    []adapter.TaskSpec
	onStart  func(adapter.TaskSpec)
	startFn  func(ctx context.Context, spec adapter.TaskSpec, idx int) (adapter.RunHandle, error)
}

func (a *fakeAdapter) Start(ctx context.Context, spec adapter.TaskSpec) (adapter.RunHandle, error) {
	a.mu.Lock()
	idx := a.started
	a.started++
	a.lastSpec = spec
	a.specs = append(a.specs, spec)
	onStart, startFn, batches, evs, runFor, gate := a.onStart, a.startFn, a.batches, a.events, a.runFor, a.gate
	a.mu.Unlock()

	if onStart != nil {
		onStart(spec)
	}
	if startFn != nil {
		return startFn(ctx, spec, idx)
	}
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if len(batches) > 0 {
		evs = batches[min(idx, len(batches)-1)]
	}
	ch := make(chan adapter.Event, max(16, len(evs)+1))
	h := &fakeHandle{ch: ch, cancelCh: make(chan struct{})}
	go func() {
		defer close(ch)
		for _, ev := range evs {
			select {
			case <-h.cancelCh:
				return
			case ch <- ev:
			}
		}
		if runFor > 0 {
			select {
			case <-h.cancelCh:
			case <-time.After(runFor):
			}
		}
	}()
	return h, nil
}

func (a *fakeAdapter) startCount() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.started
}

func (a *fakeAdapter) startedSpecs() []adapter.TaskSpec {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]adapter.TaskSpec(nil), a.specs...)
}

func (a *fakeAdapter) resetSpecs() {
	a.mu.Lock()
	a.specs, a.started = nil, 0
	a.mu.Unlock()
}

type hookEventWriter struct {
	inner         eventWriter
	onAppend      func(taskID, typ string, payload json.RawMessage) error
	onAppendUsage func(taskID, typ string, payload json.RawMessage, record store.UsageRecord) error
}

func (w *hookEventWriter) AppendEvent(ctx context.Context, taskID, typ string, payload json.RawMessage) (store.Event, error) {
	if w.onAppend != nil {
		if err := w.onAppend(taskID, typ, payload); err != nil {
			return store.Event{}, err
		}
	}
	return w.inner.AppendEvent(ctx, taskID, typ, payload)
}

func (w *hookEventWriter) AppendUsageEvent(ctx context.Context, taskID, typ string, payload json.RawMessage, record store.UsageRecord) (store.Event, store.Task, error) {
	if w.onAppendUsage != nil {
		if err := w.onAppendUsage(taskID, typ, payload, record); err != nil {
			return store.Event{}, store.Task{}, err
		}
	}
	return w.inner.AppendUsageEvent(ctx, taskID, typ, payload, record)
}

type stubProviderClient struct {
	content string
	err     error
	calls   atomic.Int32
}

func (s *stubProviderClient) Chat(_ context.Context, _ provider.ChatRequest) (*provider.ChatResponse, error) {
	s.calls.Add(1)
	if s.err != nil {
		return nil, s.err
	}
	return &provider.ChatResponse{Content: s.content, Model: "stub"}, nil
}
func (s *stubProviderClient) Kind() string         { return "stub" }
func (s *stubProviderClient) ModelDefault() string { return "stub" }

type notifyRecorder struct {
	mu     sync.Mutex
	events []notify.Event
}

func (r *notifyRecorder) PublishNotify(ev notify.Event) {
	r.mu.Lock()
	r.events = append(r.events, ev)
	r.mu.Unlock()
}

func (r *notifyRecorder) snapshot() []notify.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]notify.Event(nil), r.events...)
}

func (r *notifyRecorder) waitFor(t *testing.T, n int) []notify.Event {
	t.Helper()
	var got []notify.Event
	waitCond(t, 3*time.Second, "timed out waiting for notifications", func() bool {
		got = r.snapshot()
		return len(got) >= n
	})
	return got
}

func testSender(st *store.Store, rec *notifyRecorder) *notify.Sender {
	return &notify.Sender{Store: st, Events: rec}
}

type parkedNotifier struct {
	mu       sync.Mutex
	statuses []string
	reached  chan struct{}
	release  chan struct{}
	once     sync.Once
}

func newParkedNotifier() *parkedNotifier {
	return &parkedNotifier{reached: make(chan struct{}), release: make(chan struct{})}
}

func (n *parkedNotifier) NotifyApproval(context.Context, string, string, string) {}
func (n *parkedNotifier) NotifyTaskTerminal(ctx context.Context, _, _, status string) {
	n.mu.Lock()
	n.statuses = append(n.statuses, status)
	first := len(n.statuses) == 1
	n.mu.Unlock()
	if !first {
		return
	}
	close(n.reached)
	select {
	case <-n.release:
	case <-ctx.Done():
	}
}
func (n *parkedNotifier) releaseAll() { n.once.Do(func() { close(n.release) }) }
func (n *parkedNotifier) announced() []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return append([]string(nil), n.statuses...)
}

type prepareCall struct {
	TaskID, Cwd string
	Requested   workspace.RequestedMode
}
type captureCall struct {
	TaskID   string
	EventSeq int
	Meta     workspace.Metadata
}
type restoreCall struct {
	TaskID string
	Meta   workspace.Metadata
	CP     workspace.Checkpoint
}
type prepareForkCall struct {
	NewTaskID string
	Source    workspace.Metadata
	CP        workspace.Checkpoint
}

type fakeWorkspaceRuntime struct {
	mu                                               sync.Mutex
	prepares                                         []prepareCall
	cleanups                                         []string
	captures                                         []captureCall
	restores, treeRestores                           []restoreCall
	prepareForks                                     []prepareForkCall
	resolveSource                                    func(context.Context, string) (workspace.SourceMetadata, error)
	capture                                          func(context.Context, workspace.Metadata, string, int) (workspace.Checkpoint, error)
	restore                                          func(context.Context, workspace.Metadata, string, workspace.Checkpoint) error
	treeDiff                                         func(string, string) ([]workspace.Change, error)
	inspectFinalizableFn                             func(context.Context, workspace.Metadata) (workspace.FinalizeInspection, error)
	failPrep, failCapture, failRestore               error
	failTreeDiff, failInspectFinalizable, releaseErr error
	detached, ancestorResult                         bool
	integrationTarget, fastForwardTargetBranch       string
	finalizeInspection                               *workspace.FinalizeInspection
	finalizeStarted, finalizeRelease                 chan struct{}
	finalizeOnce                                     sync.Once
	fastForwardMeta, releaseMeta                     workspace.Metadata
	fastForwardCalls                                 int
}

func (f *fakeWorkspaceRuntime) ResolveSource(ctx context.Context, cwd string) (workspace.SourceMetadata, error) {
	if f.resolveSource != nil {
		return f.resolveSource(ctx, cwd)
	}
	tb, err := f.CurrentBranch(ctx, cwd)
	if err != nil {
		return workspace.SourceMetadata{}, err
	}
	return workspace.SourceMetadata{Cwd: cwd, SourceRoot: cwd, Scope: ".", TargetBranch: tb, HeadOID: strings.Repeat("d", 40)}, nil
}

func (f *fakeWorkspaceRuntime) CurrentBranch(context.Context, string) (string, error) {
	if f.detached {
		return "", nil
	}
	return "main", nil
}

func (f *fakeWorkspaceRuntime) Prepare(_ context.Context, taskID, cwd string, req workspace.RequestedMode) (workspace.Metadata, error) {
	f.mu.Lock()
	f.prepares = append(f.prepares, prepareCall{TaskID: taskID, Cwd: cwd, Requested: req})
	fail := f.failPrep
	f.mu.Unlock()
	if fail != nil {
		return workspace.Metadata{}, fail
	}
	root := filepath.Join(cwd, "wt-"+taskID)
	cwdPath := filepath.Join(root, "sub")
	_ = os.MkdirAll(cwdPath, 0o755)
	return workspace.Metadata{
		Mode: workspace.ResolvedWorktree, SourceRoot: cwd, Root: root, Cwd: cwdPath,
		Scope: "sub", BaseOID: strings.Repeat("d", 40), Branch: "kin/task/" + strings.ToLower(taskID),
	}, nil
}

func (f *fakeWorkspaceRuntime) CleanupPrepared(_ context.Context, taskID string, _ workspace.Metadata) error {
	f.mu.Lock()
	f.cleanups = append(f.cleanups, taskID)
	f.mu.Unlock()
	return nil
}

func (f *fakeWorkspaceRuntime) Capture(ctx context.Context, meta workspace.Metadata, taskID string, seq int) (workspace.Checkpoint, error) {
	f.mu.Lock()
	f.captures = append(f.captures, captureCall{TaskID: taskID, EventSeq: seq, Meta: meta})
	fail := f.failCapture
	f.mu.Unlock()
	if fail != nil {
		return workspace.Checkpoint{}, fail
	}
	if f.capture != nil {
		return f.capture(ctx, meta, taskID, seq)
	}
	return workspace.Checkpoint{TaskID: taskID, EventSeq: seq, SizeBytes: 42, CreatedAt: 99, HeadOID: strings.Repeat("a", 40), TreeOID: strings.Repeat("b", 40)}, nil
}

func (f *fakeWorkspaceRuntime) ListTreeChanges(_ context.Context, _ string, _ workspace.Metadata, base, head string) ([]workspace.Change, error) {
	if f.treeDiff != nil {
		return f.treeDiff(base, head)
	}
	return nil, f.failTreeDiff
}

func (f *fakeWorkspaceRuntime) doRestore(ctx context.Context, meta workspace.Metadata, taskID string, cp workspace.Checkpoint, dst *[]restoreCall) error {
	f.mu.Lock()
	*dst = append(*dst, restoreCall{TaskID: taskID, Meta: meta, CP: cp})
	fail := f.failRestore
	f.mu.Unlock()
	if fail != nil {
		return fail
	}
	if f.restore != nil {
		return f.restore(ctx, meta, taskID, cp)
	}
	return nil
}

func (f *fakeWorkspaceRuntime) Restore(ctx context.Context, m workspace.Metadata, id string, cp workspace.Checkpoint) error {
	return f.doRestore(ctx, m, id, cp, &f.restores)
}

func (f *fakeWorkspaceRuntime) RestoreTreeOntoCurrent(ctx context.Context, m workspace.Metadata, id string, cp workspace.Checkpoint) error {
	return f.doRestore(ctx, m, id, cp, &f.treeRestores)
}

func (f *fakeWorkspaceRuntime) PrepareFork(_ context.Context, newTaskID string, src workspace.Metadata, cp workspace.Checkpoint) (workspace.Metadata, error) {
	f.mu.Lock()
	f.prepareForks = append(f.prepareForks, prepareForkCall{NewTaskID: newTaskID, Source: src, CP: cp})
	f.mu.Unlock()
	root := filepath.Join(src.SourceRoot, "fork-"+newTaskID)
	cwdPath := filepath.Join(root, src.Scope)
	_ = os.MkdirAll(cwdPath, 0o755)
	return workspace.Metadata{
		Mode: workspace.ResolvedWorktree, Generation: 1, SourceRoot: src.SourceRoot, Root: root,
		Cwd: cwdPath, Scope: src.Scope, BaseOID: src.BaseOID, Branch: "kin/task/" + strings.ToLower(newTaskID), TargetBranch: src.TargetBranch,
	}, nil
}

func (f *fakeWorkspaceRuntime) PrepareGeneration(_ context.Context, taskID string, gen int, src workspace.SourceMetadata) (workspace.Metadata, error) {
	f.mu.Lock()
	fail := f.failPrep
	f.mu.Unlock()
	if fail != nil {
		return workspace.Metadata{}, fail
	}
	root := filepath.Join(src.SourceRoot, taskID+"-g"+fmt.Sprint(gen))
	cwdPath := filepath.Join(root, src.Scope)
	_ = os.MkdirAll(cwdPath, 0o755)
	return workspace.Metadata{
		Mode: workspace.ResolvedWorktree, Generation: gen, SourceRoot: src.SourceRoot, Root: root,
		Cwd: cwdPath, Scope: src.Scope, BaseOID: src.HeadOID, Branch: "kin/task/" + strings.ToLower(taskID) + "/g" + fmt.Sprint(gen), TargetBranch: src.TargetBranch,
	}, nil
}

func (f *fakeWorkspaceRuntime) InspectGeneration(_ context.Context, m workspace.Metadata) (workspace.Inspection, error) {
	return workspace.Inspection{Exists: m.Root != "", Branch: m.Branch, Path: m.Root}, nil
}

func (f *fakeWorkspaceRuntime) CapturePrepared(_ context.Context, _ workspace.Metadata, id string) (workspace.Checkpoint, error) {
	if f.failCapture != nil {
		return workspace.Checkpoint{}, f.failCapture
	}
	return workspace.Checkpoint{TaskID: id, HeadOID: "prepared-head", TreeOID: "prepared-tree", SizeBytes: 100, CreatedAt: time.Now().UnixMilli()}, nil
}

func (f *fakeWorkspaceRuntime) InspectFinalizable(ctx context.Context, m workspace.Metadata) (workspace.FinalizeInspection, error) {
	if f.inspectFinalizableFn != nil {
		return f.inspectFinalizableFn(ctx, m)
	}
	if f.failInspectFinalizable != nil {
		return workspace.FinalizeInspection{}, f.failInspectFinalizable
	}
	if f.finalizeStarted != nil {
		f.finalizeOnce.Do(func() { close(f.finalizeStarted) })
	}
	if f.finalizeRelease != nil {
		select {
		case <-f.finalizeRelease:
		case <-ctx.Done():
			return workspace.FinalizeInspection{}, ctx.Err()
		}
	}
	if f.finalizeInspection != nil {
		return *f.finalizeInspection, nil
	}
	return workspace.FinalizeInspection{HeadOID: m.BaseOID, TreeOID: "tree-oid"}, nil
}

func (f *fakeWorkspaceRuntime) InspectIntegrationTarget(_ context.Context, m workspace.Metadata, _ string) (string, error) {
	if f.integrationTarget != "" {
		return f.integrationTarget, nil
	}
	return m.BaseOID, nil
}

func (f *fakeWorkspaceRuntime) IsAncestor(context.Context, workspace.Metadata, string, string) (bool, error) {
	return f.ancestorResult, nil
}

func (f *fakeWorkspaceRuntime) FastForward(_ context.Context, m workspace.Metadata, target, _, finalHeadOID string) (string, error) {
	f.mu.Lock()
	f.fastForwardMeta, f.fastForwardTargetBranch = m, target
	f.fastForwardCalls++
	f.mu.Unlock()
	return finalHeadOID, nil
}

func (f *fakeWorkspaceRuntime) FinalizeFastForward(_ context.Context, m workspace.Metadata, _ string) (string, error) {
	return m.BaseOID, nil
}

func (f *fakeWorkspaceRuntime) Release(_ context.Context, m workspace.Metadata) error {
	f.mu.Lock()
	f.releaseMeta = m
	err := f.releaseErr
	f.mu.Unlock()
	return err
}

func (f *fakeWorkspaceRuntime) ReleaseAndPrune(ctx context.Context, m workspace.Metadata, _ string) error {
	return f.Release(ctx, m)
}

func (f *fakeWorkspaceRuntime) getCaptures() []captureCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]captureCall(nil), f.captures...)
}
func (f *fakeWorkspaceRuntime) getRestores() []restoreCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]restoreCall(nil), f.restores...)
}
func (f *fakeWorkspaceRuntime) getTreeRestores() []restoreCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]restoreCall(nil), f.treeRestores...)
}
func (f *fakeWorkspaceRuntime) getForks() []prepareForkCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]prepareForkCall(nil), f.prepareForks...)
}
func (f *fakeWorkspaceRuntime) getFFCalls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.fastForwardCalls
}
func (f *fakeWorkspaceRuntime) setFailPrep(err error) {
	f.mu.Lock()
	f.failPrep = err
	f.mu.Unlock()
}
