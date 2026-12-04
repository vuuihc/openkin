package node

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"nhooyr.io/websocket"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
	"github.com/vuuihc/openkin/internal/workspace"
)

type testConn struct {
	deviceID  string
	gen       uint64
	mu        sync.Mutex
	frames    []worker.Frame
	calls     int
	sendErr   error
	onSend    func(call int, frame worker.Frame) error
	slowKind  string
	slowWrite time.Duration
}

func newTestConn(deviceID string) *testConn {
	return &testConn{deviceID: deviceID, gen: connGenerations.Add(1)}
}

func (c *testConn) DeviceID() string                       { return c.deviceID }
func (c *testConn) Generation() uint64                     { return c.gen }
func (c *testConn) Close(_ websocket.StatusCode, _ string) {}

func (c *testConn) Send(_ context.Context, frame worker.Frame) error {
	if frame.Kind == c.slowKind && c.slowWrite > 0 {
		time.Sleep(c.slowWrite)
	}
	c.mu.Lock()
	c.calls++
	call, onSend, sendErr := c.calls, c.onSend, c.sendErr
	c.mu.Unlock()
	if onSend != nil {
		if err := onSend(call, frame); err != nil {
			return err
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if sendErr != nil {
		return sendErr
	}
	c.frames = append(c.frames, frame)
	return nil
}

func (c *testConn) sent() []worker.Frame {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]worker.Frame(nil), c.frames...)
}

func (c *testConn) attempts() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.calls
}

func mustFrame(t *testing.T, kind string, payload any) worker.Frame {
	t.Helper()
	f, err := worker.NewFrame(kind, payload)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func mustDecode[T any](t *testing.T, frame worker.Frame) T {
	t.Helper()
	v, err := Decode[T](frame)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func framesOfKind(frames []worker.Frame, kind string) []worker.Frame {
	var out []worker.Frame
	for _, f := range frames {
		if f.Kind == kind {
			out = append(out, f)
		}
	}
	return out
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(2 * time.Millisecond) {
		if cond() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

func waitForKind(t *testing.T, conn *testConn, kind string) worker.Frame {
	t.Helper()
	var last worker.Frame
	waitFor(t, kind+" frame", func() bool {
		fs := framesOfKind(conn.sent(), kind)
		if len(fs) == 0 {
			return false
		}
		last = fs[len(fs)-1]
		return true
	})
	return last
}

type fakeAgent struct {
	events   []adapter.Event
	block    bool
	finished chan struct{}
	mu       sync.Mutex
	specs    []adapter.TaskSpec
	starts   int
}

func (f *fakeAgent) Start(ctx context.Context, spec adapter.TaskSpec) (adapter.RunHandle, error) {
	f.mu.Lock()
	f.specs = append(f.specs, spec)
	f.starts++
	f.mu.Unlock()
	ch := make(chan adapter.Event, len(f.events)+1)
	go func() {
		defer close(ch)
		if f.block {
			<-ctx.Done()
			return
		}
		for _, ev := range f.events {
			select {
			case ch <- ev:
			case <-ctx.Done():
				return
			}
		}
		if f.finished != nil {
			close(f.finished)
		}
	}()
	return &fakeHandle{ch: ch}, nil
}

func (f *fakeAgent) lastSpec(t *testing.T) adapter.TaskSpec {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.specs) == 0 {
		t.Fatal("agent was never started")
	}
	return f.specs[len(f.specs)-1]
}

func (f *fakeAgent) startCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.starts
}

type fakeHandle struct {
	ch       chan adapter.Event
	canceled bool
}

func (h *fakeHandle) Events() <-chan adapter.Event { return h.ch }
func (h *fakeHandle) Cancel() error                { h.canceled = true; return nil }

type mixedRunners map[string]adapter.Adapter

func (r mixedRunners) Runnable(_ context.Context, agentID string) (adapter.Adapter, error) {
	if found, ok := r[agentID]; ok {
		return found, nil
	}
	return nil, errors.New("agent " + agentID + " is not installed on this machine")
}

func testEvent(t *testing.T, kind string) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(adapter.Event{Type: kind, Payload: json.RawMessage(`{"n":1}`)})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func drainHandle(t *testing.T, h *Handle) []adapter.Event {
	t.Helper()
	var out []adapter.Event
	for ev := range h.Events() {
		out = append(out, ev)
	}
	return out
}

type fakeInbox struct {
	mu       sync.Mutex
	asked    []task.CreateApprovalRequest
	rows     map[string]store.Approval
	refuse   error
	waitErr  error
	waits    int
	decision chan string
	wake     chan struct{}
}

func newFakeInbox() *fakeInbox {
	return &fakeInbox{rows: map[string]store.Approval{}, decision: make(chan string, 8), wake: make(chan struct{})}
}

func (f *fakeInbox) bump() { close(f.wake); f.wake = make(chan struct{}) }

func (f *fakeInbox) RequestApproval(_ context.Context, req task.CreateApprovalRequest) (store.Approval, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.refuse != nil {
		return store.Approval{}, f.refuse
	}
	f.asked = append(f.asked, req)
	id := "apr-" + strconv.Itoa(len(f.asked))
	row := store.Approval{ID: id, TaskID: req.TaskID, Kind: req.Kind, Decision: store.DecisionPending}
	f.rows[id] = row
	return row, nil
}

func (f *fakeInbox) WaitApproval(ctx context.Context, id string, timeout time.Duration) (store.Approval, error) {
	f.mu.Lock()
	f.waits++
	f.mu.Unlock()
	var timer <-chan time.Time
	if timeout > 0 {
		tm := time.NewTimer(timeout)
		defer tm.Stop()
		timer = tm.C
	}
	for {
		f.mu.Lock()
		row, ok := f.rows[id]
		waitErr, wake := f.waitErr, f.wake
		f.mu.Unlock()
		if waitErr != nil {
			return store.Approval{}, waitErr
		}
		if !ok {
			return store.Approval{}, store.ErrNotFound
		}
		if row.Decision != store.DecisionPending {
			return row, nil
		}
		select {
		case dec := <-f.decision:
			f.mu.Lock()
			row, exists := f.rows[id]
			if !exists {
				f.mu.Unlock()
				return store.Approval{}, store.ErrNotFound
			}
			row.Decision = dec
			f.rows[id] = row
			f.mu.Unlock()
			return row, nil
		case <-wake:
		case <-timer:
			return row, nil
		case <-ctx.Done():
			return store.Approval{}, ctx.Err()
		}
	}
}

func (f *fakeInbox) GetApproval(_ context.Context, id string) (store.Approval, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if row, ok := f.rows[id]; ok {
		return row, nil
	}
	return store.Approval{}, store.ErrNotFound
}

func (f *fakeInbox) Decide(_ context.Context, id, decision, via string) (store.Approval, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	row, ok := f.rows[id]
	if !ok {
		return store.Approval{}, store.ErrNotFound
	}
	if row.Decision != store.DecisionPending {
		return store.Approval{}, task.ErrAlreadyDecided
	}
	row.Decision, row.DecidedVia = decision, &via
	f.rows[id] = row
	return row, nil
}

func (f *fakeInbox) decided(id string) (string, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	row := f.rows[id]
	if row.DecidedVia == nil {
		return row.Decision, ""
	}
	return row.Decision, *row.DecidedVia
}

func (f *fakeInbox) setWaitErr(err error) { f.mu.Lock(); f.waitErr = err; f.bump(); f.mu.Unlock() }
func (f *fakeInbox) drop(id string)       { f.mu.Lock(); delete(f.rows, id); f.bump(); f.mu.Unlock() }
func (f *fakeInbox) questions() []task.CreateApprovalRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]task.CreateApprovalRequest(nil), f.asked...)
}

type uploadServer struct {
	*httptest.Server
	mu      sync.Mutex
	files   map[string][]byte
	hits    int
	token   string
	prefix  string
	chunked bool
}

func newUploadServer(t *testing.T, token string) *uploadServer {
	t.Helper()
	up := &uploadServer{files: map[string][]byte{}, token: token}
	up.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up.mu.Lock()
		up.hits++
		up.mu.Unlock()
		name, ok := strings.CutPrefix(strings.TrimPrefix(r.URL.Path, up.prefix), "/api/uploads/")
		if !ok {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+up.token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		up.mu.Lock()
		data, found := up.files[name]
		chunked := up.chunked
		up.mu.Unlock()
		if !found {
			http.NotFound(w, r)
			return
		}
		if chunked {
			w.WriteHeader(http.StatusOK)
			w.(http.Flusher).Flush()
		}
		_, _ = w.Write(data)
	}))
	t.Cleanup(up.Close)
	return up
}

func (up *uploadServer) put(name string, data []byte) {
	up.mu.Lock()
	up.files[name] = data
	up.mu.Unlock()
}

func (up *uploadServer) requests() int {
	up.mu.Lock()
	defer up.mu.Unlock()
	return up.hits
}

func newFetcher(t *testing.T, up *uploadServer, opts ...func(*AttachmentFetcher)) *AttachmentFetcher {
	t.Helper()
	f, err := NewAttachmentFetcher(up.URL+up.prefix, up.token, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, opt := range opts {
		opt(f)
	}
	return f
}

func uploadsFor(t *testing.T, names ...string) string {
	t.Helper()
	dir := t.TempDir()
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("bytes"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

var querySeq atomic.Uint64

func responderOn(t *testing.T, roots ...string) (*Responder, *testConn) {
	t.Helper()
	conn := newTestConn("device-responder-" + t.Name())
	r := &Responder{Roots: roots, Warn: func(format string, args ...any) { t.Logf("node: "+format, args...) }}
	r.SetSender(conn.Send)
	return r, conn
}

func repoOn(t *testing.T, root string) (*Responder, *testConn) {
	r, conn := responderOn(t, root)
	r.Workspace = workspace.NewManager(root)
	return r, conn
}

func put(t *testing.T, r *Responder, conn *testConn, method string, params any) worker.QueryResult {
	t.Helper()
	raw, err := json.Marshal(params)
	if err != nil {
		t.Fatal(err)
	}
	id := "q-" + strconv.FormatUint(querySeq.Add(1), 10)
	if err := r.Handle(context.Background(), mustFrame(t, "query", worker.Query{ID: id, Method: method, Params: raw})); err != nil {
		t.Fatalf("Handle(%s) = %v", method, err)
	}
	var got worker.QueryResult
	waitFor(t, "answer "+id, func() bool {
		for _, f := range framesOfKind(conn.sent(), "query.result") {
			if res := mustDecode[worker.QueryResult](t, f); res.ID == id {
				got = res
				return true
			}
		}
		return false
	})
	return got
}

func putInto[T any](t *testing.T, r *Responder, conn *testConn, method string, params any) T {
	t.Helper()
	res := put(t, r, conn, method, params)
	if res.Error != "" {
		t.Fatalf("%s refused: %s", method, res.Error)
	}
	var out T
	if err := res.Into(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

func refusePut(t *testing.T, r *Responder, conn *testConn, method string, params any) string {
	t.Helper()
	res := put(t, r, conn, method, params)
	if res.Error == "" {
		t.Fatalf("%s answered instead of refused: %s", method, string(res.Result))
	}
	return res.Error
}

func gitCmdIn(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null",
		"GIT_AUTHOR_NAME=Kin Test", "GIT_AUTHOR_EMAIL=owner@example.com",
		"GIT_COMMITTER_NAME=Kin Test", "GIT_COMMITTER_EMAIL=owner@example.com", "GIT_TERMINAL_PROMPT=0")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
}

func gitRepo(t *testing.T, path string) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not available")
	}
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
	gitCmdIn(t, path, "init", "-b", "main")
	gitCmdIn(t, path, "config", "user.email", "owner@example.com")
	gitCmdIn(t, path, "config", "user.name", "Kin Test")
	gitCmdIn(t, path, "config", "gc.auto", "0")
	if err := os.WriteFile(filepath.Join(path, "README"), []byte("hi\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitCmdIn(t, path, "add", "README")
	gitCmdIn(t, path, "commit", "-m", "init")
	gitCmdIn(t, path, "branch", "dev")
	return path
}
