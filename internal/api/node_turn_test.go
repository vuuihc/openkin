package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"nhooyr.io/websocket"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

type emptyRunners struct{}

func (emptyRunners) Runnable(_ context.Context, agentID string) (adapter.Adapter, error) {
	return nil, fmt.Errorf("%s was uninstalled on this machine", agentID)
}

type blockingAgent struct{ started chan struct{} }

func (a *blockingAgent) Start(ctx context.Context, _ adapter.TaskSpec) (adapter.RunHandle, error) {
	ch := make(chan adapter.Event, 1)
	if a.started != nil {
		close(a.started)
	}
	go func() { <-ctx.Done(); close(ch) }()
	return &testHandle{ch: ch}, nil
}

type flapAgent struct {
	started chan struct{}
	release <-chan struct{}
	events  []adapter.Event
}

func (a *flapAgent) Start(ctx context.Context, _ adapter.TaskSpec) (adapter.RunHandle, error) {
	ch := make(chan adapter.Event, len(a.events)+1)
	go func() {
		defer close(ch)
		for i, ev := range a.events {
			if i == 1 {
				close(a.started)
				select {
				case <-a.release:
				case <-ctx.Done():
					return
				}
			}
			select {
			case ch <- ev:
			case <-ctx.Done():
				return
			}
		}
	}()
	return &testHandle{ch: ch}, nil
}

func startExecutor(t *testing.T, hubURL, deviceToken string, roots []string, ad adapter.Adapter) *node.Executor {
	t.Helper()
	return startRunners(t, hubURL, deviceToken, roots, e2eRunners{agent: ad})
}

func awaitOnline(t *testing.T, conns *node.Connections, deviceID string) {
	t.Helper()
	awaitConnected(t, conns, deviceID)
}

func taskErrors(t *testing.T, s *Server, taskID string) string {
	t.Helper()
	events, err := s.Store.ListEvents(t.Context(), taskID, 0)
	if err != nil {
		t.Fatal(err)
	}
	var msgs []string
	for _, ev := range events {
		if ev.Type == "error" {
			msgs = append(msgs, string(ev.Payload))
		}
	}
	return strings.Join(msgs, " | ")
}

func TestRemoteTurnEndToEnd(t *testing.T) {
	s, master, conns, turns := remoteHub(t)
	hub := httptest.NewServer(s.Handler())
	defer hub.Close()
	deviceToken, deviceID := pairDevice(t, s.Handler(), master)

	work := t.TempDir()
	executor := startExecutor(t, hub.URL, deviceToken, []string{work}, &testAdapter{events: []adapter.Event{
		{Type: "task_started", Payload: json.RawMessage(`{"session_id":"remote-session-1","subtype":"init"}`)},
		{Type: "message", Payload: json.RawMessage(`{"role":"assistant","content":[{"type":"text","text":"done over here"}],"partial":false}`)},
		{Type: "result", Payload: json.RawMessage(`{"cost_usd":0.03,"tokens_in":7,"tokens_out":9,"is_error":false}`)},
	}})
	awaitOnline(t, conns, deviceID)

	created := createTask(t, s.Handler(), master, map[string]any{
		"agent": "claude-code", "cwd": work, "prompt": "do the thing over there", "executing_device_id": deviceID,
	})
	if created.ExecutingDeviceID != deviceID {
		t.Fatalf("created = %+v", created)
	}
	awaitTaskStatus(t, s, created.ID, task.StatusSucceeded)

	events, err := s.Store.ListEvents(t.Context(), created.ID, 0)
	if err != nil || len(events) != 4 {
		t.Fatalf("events = %+v, err=%v", events, err)
	}
	var types []string
	for i, ev := range events {
		if ev.Seq != i+1 {
			t.Fatalf("event %d seq=%d", i, ev.Seq)
		}
		types = append(types, ev.Type)
	}
	if strings.Join(types, ",") != "message,task_started,message,result" {
		t.Fatalf("types = %v", types)
	}
	stored, err := s.Store.GetTask(t.Context(), created.ID)
	if err != nil || stored.SessionRef == nil || *stored.SessionRef != "remote-session-1" ||
		stored.TokensIn != 7 || stored.TokensOut != 9 || stored.CostUSD == nil || *stored.CostUSD != 0.03 {
		t.Fatalf("stored = %+v, err=%v", stored, err)
	}
	if len(turns.Running("")) != 0 || len(executor.Running()) != 0 {
		t.Fatalf("open turns: hub=%v node=%v", turns.Running(""), executor.Running())
	}
}

func TestRemoteTurnFailureAndValidationCases(t *testing.T) {
	t.Run("turn failure modes", func(t *testing.T) {
		for _, tc := range []struct {
			name        string
			connect     bool
			runners     node.Runners
			cwdRelative bool
			wantMsg     string
		}{
			{"outside roots", true, e2eRunners{agent: &testAdapter{events: []adapter.Event{{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)}}}}, false, ""},
			{"device offline", false, nil, false, ""},
			{"agent uninstalled", true, emptyRunners{}, true, "uninstalled"},
			{"cwd not prepared on hub", true, e2eRunners{agent: &testAdapter{}}, false, "not a directory this machine works in"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				s, master, conns, turns := remoteHub(t)
				_, deviceID := pairDevice(t, s.Handler(), master)
				work := t.TempDir()
				cwd := t.TempDir()
				if tc.cwdRelative {
					cwd = work
				} else if tc.name == "cwd not prepared on hub" {
					cwd = filepath.Join(work, "checkout")
				}
				if tc.connect {
					hub := httptest.NewServer(s.Handler())
					defer hub.Close()
					// Need device token to connect: pair fresh if needed.
					tok, id := pairDevice(t, s.Handler(), master)
					deviceID = id
					startRunners(t, hub.URL, tok, []string{work}, tc.runners)
					awaitOnline(t, conns, deviceID)
				}
				created := createTask(t, s.Handler(), master, map[string]any{
					"agent": "claude-code", "cwd": cwd, "prompt": "p", "executing_device_id": deviceID,
				})
				if tc.name == "cwd not prepared on hub" && (created.ExecutionCwd != cwd || created.WorkspaceMode == "worktree" || created.WorkspacePolicy != string(store.WorkspacePolicyShared)) {
					t.Fatalf("hub rewrote remote task: %+v", created)
				}
				awaitTaskStatus(t, s, created.ID, task.StatusFailed)
				msg := taskErrors(t, s, created.ID)
				if msg == "" || (tc.wantMsg != "" && !strings.Contains(msg, tc.wantMsg)) {
					t.Fatalf("error = %q, want %q", msg, tc.wantMsg)
				}
				if len(turns.Running("")) != 0 {
					t.Fatalf("turns left open: %v", turns.Running(""))
				}
			})
		}
	})

	t.Run("create validation", func(t *testing.T) {
		s, master, conns, _ := remoteHub(t)
		hub := httptest.NewServer(s.Handler())
		defer hub.Close()
		tok, deviceID := pairDevice(t, s.Handler(), master)
		work := t.TempDir()
		startExecutor(t, hub.URL, tok, []string{work}, &testAdapter{})
		awaitOnline(t, conns, deviceID)

		_, revokedID := pairDevice(t, s.Handler(), master)
		if err := s.Store.RevokeDeviceCredential(t.Context(), revokedID, time.Now().UnixMilli()); err != nil {
			t.Fatal(err)
		}

		for _, tc := range []struct {
			name   string
			body   map[string]any
			status int
			says   string
			notSay string
		}{
			{"unknown device", map[string]any{"agent": "claude-code", "cwd": work, "prompt": "p", "executing_device_id": "missing"}, http.StatusBadRequest, "unknown device", ""},
			{"hub own id", map[string]any{"agent": "claude-code", "cwd": work, "prompt": "p", "executing_device_id": "hub-machine"}, http.StatusBadRequest, "agent", "unknown device"},
			{"revoked device", map[string]any{"agent": "claude-code", "cwd": work, "prompt": "p", "executing_device_id": revokedID}, http.StatusBadRequest, "revoked", ""},
			{"worktree on remote", map[string]any{"agent": "claude-code", "cwd": work, "prompt": "p", "workspace_mode": "worktree", "executing_device_id": deviceID}, http.StatusBadRequest, "another machine", ""},
			{"unusable agent on remote", map[string]any{"agent": "codex", "cwd": work, "prompt": "p", "executing_device_id": deviceID}, http.StatusBadRequest, "not signed in", ""},
			{"valid agent on remote", map[string]any{"agent": "claude-code", "cwd": work, "prompt": "p", "executing_device_id": deviceID}, http.StatusCreated, "", ""},
		} {
			t.Run(tc.name, func(t *testing.T) {
				rec := postJSON(t, s.Handler(), "/api/tasks", master, tc.body)
				mustStatus(t, rec, tc.status)
				if tc.says != "" && !strings.Contains(rec.Body.String(), tc.says) {
					t.Fatalf("body = %s, want %q", rec.Body.String(), tc.says)
				}
				if tc.notSay != "" && strings.Contains(rec.Body.String(), tc.notSay) {
					t.Fatalf("body = %s, unexpectedly contained %q", rec.Body.String(), tc.notSay)
				}
			})
		}
	})
}

func TestRemoteTurnDisconnectAndReconnect(t *testing.T) {
	t.Run("disconnect ends turn and drains hub", func(t *testing.T) {
		s, master, conns, turns := remoteHub(t)
		hub := httptest.NewServer(s.Handler())
		defer hub.Close()
		tok, deviceID := pairDevice(t, s.Handler(), master)
		work := t.TempDir()
		blocking := &blockingAgent{started: make(chan struct{})}
		executor := &node.Executor{Runners: e2eRunners{agent: blocking}, Roots: []string{work}}
		ctx, cancel := context.WithCancel(context.Background())
		go func() {
			_ = node.Run(ctx, node.ClientConfig{
				HubURL: hub.URL, Token: tok, Hello: helloFunc(nodeHello(work)),
				OnFrame: executor.Handle, OnReady: executor.SetSender,
			})
		}()
		awaitOnline(t, conns, deviceID)

		created := createTask(t, s.Handler(), master, map[string]any{"agent": "claude-code", "cwd": work, "prompt": "run", "executing_device_id": deviceID})
		select {
		case <-blocking.started:
		case <-time.After(10 * time.Second):
			t.Fatal("turn never started")
		}
		cancel()
		awaitTaskStatus(t, s, created.ID, task.StatusFailed)
		if taskErrors(t, s, created.ID) == "" {
			t.Fatal("disconnect had no error explanation")
		}
		awaitUntil(t, 10*time.Second, "turns drained", func() bool { return len(turns.Running("")) == 0 })
	})

	t.Run("dropped connection survives within grace", func(t *testing.T) {
		s, master, conns, turns := remoteHub(t)
		turns.ReconnectGrace = 10 * time.Second
		hub := httptest.NewServer(s.Handler())
		defer hub.Close()
		tok, deviceID := pairDevice(t, s.Handler(), master)
		work := t.TempDir()
		release := make(chan struct{})
		ag := &flapAgent{
			started: make(chan struct{}),
			release: release,
			events: []adapter.Event{
				{Type: "message", Payload: json.RawMessage(`{"text":"before"}`)},
				{Type: "message", Payload: json.RawMessage(`{"text":"after"}`)},
				{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)},
			},
		}
		executor := startRunners(t, hub.URL, tok, []string{work}, e2eRunners{agent: ag})
		awaitOnline(t, conns, deviceID)

		created := createTask(t, s.Handler(), master, map[string]any{"agent": "claude-code", "cwd": work, "prompt": "flap", "executing_device_id": deviceID})
		select {
		case <-ag.started:
		case <-time.After(10 * time.Second):
			t.Fatal("turn never started")
		}
		awaitUntil(t, 10*time.Second, "first event reached hub", func() bool {
			evs, err := s.Store.ListEvents(t.Context(), created.ID, 0)
			return err == nil && len(evs) >= 2
		})

		sender, err := conns.Get(deviceID)
		if err != nil {
			t.Fatal(err)
		}
		sender.Close(websocket.StatusGoingAway, "test flap")
		awaitUntil(t, 5*time.Second, "hub noticed disconnect", func() bool { return !conns.Connected(deviceID) })

		close(release)
		awaitTaskStatus(t, s, created.ID, task.StatusSucceeded)
		events, err := s.Store.ListEvents(t.Context(), created.ID, 0)
		if err != nil || len(events) != 4 || taskErrors(t, s, created.ID) != "" {
			t.Fatalf("events=%+v err=%v errs=%q", events, err, taskErrors(t, s, created.ID))
		}
		awaitUntil(t, 10*time.Second, "executor drained", func() bool { return len(turns.Running("")) == 0 && len(executor.Running()) == 0 })
	})
}

func TestForkAndRemoteWorkspaceIsolation(t *testing.T) {
	s, master, conns, _ := remoteHub(t)
	hub := httptest.NewServer(s.Handler())
	defer hub.Close()
	tok, deviceID := pairDevice(t, s.Handler(), master)
	work := t.TempDir()
	mustWriteFile(t, filepath.Join(work, "here.txt"), "hub\n")
	startExecutor(t, hub.URL, tok, []string{work}, &testAdapter{})
	awaitOnline(t, conns, deviceID)

	source := createTask(t, s.Handler(), master, map[string]any{"agent": "claude-code", "cwd": work, "prompt": "work", "executing_device_id": deviceID})
	awaitTaskStatus(t, s, source.ID, task.StatusFailed)

	forked := doJSON[store.Task](t, s.Handler(), http.MethodPost, "/api/tasks/"+source.ID+"/fork", master, map[string]any{}, http.StatusCreated)
	if forked.ExecutingDeviceID != deviceID || forked.WorkspacePolicy != string(store.WorkspacePolicyShared) ||
		forked.WorkspaceMode == "worktree" || forked.ExecutionCwd != work || forked.Cwd != work {
		t.Fatalf("forked = %+v", forked)
	}

	listRec := doHTTP(t, s.Handler(), http.MethodGet, "/api/tasks/"+source.ID+"/workspace/list?path=.", master, nil)
	mustStatus(t, listRec, http.StatusServiceUnavailable)
	if strings.Contains(listRec.Body.String(), "here.txt") || strings.Contains(listRec.Body.String(), "entries") {
		t.Fatalf("hub leaked local workspace: %s", listRec.Body.String())
	}
	mustStatus(t, doHTTP(t, s.Handler(), http.MethodPut, "/api/tasks/"+source.ID+"/workspace/file", master,
		map[string]string{"path": "note.txt", "content": "clobbered"}), http.StatusConflict)
	if _, err := os.Stat(filepath.Join(work, "note.txt")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("hub wrote local file: %v", err)
	}
}

func TestUnknownTurnCancellation(t *testing.T) {
	s, master, _, _ := remoteHub(t)
	hub := httptest.NewServer(s.Handler())
	defer hub.Close()
	tok, _ := pairDevice(t, s.Handler(), master)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "ws"+hub.URL[len("http"):]+node.Path, &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": []string{"Bearer " + tok}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close(websocket.StatusNormalClosure, "")
	hello, _ := worker.NewFrame("hello", nodeHello("/code/kin"))
	if err := node.WriteFrame(ctx, ws, hello); err != nil {
		t.Fatal(err)
	}
	if ack, err := node.ReadFrame(ctx, ws); err != nil || ack.Kind != "hello_ack" {
		t.Fatalf("handshake: %q %v", ack.Kind, err)
	}

	expectCancel := func(frame worker.Frame, wantID string) {
		t.Helper()
		if err := node.WriteFrame(ctx, ws, frame); err != nil {
			t.Fatal(err)
		}
		down, err := node.ReadFrame(ctx, ws)
		if err != nil || down.Kind != "turn.cancel" {
			t.Fatalf("reply = %+v err=%v", down, err)
		}
		got, err := node.Decode[worker.TurnCancel](down)
		if err != nil || got.TurnID != wantID || !strings.Contains(got.Reason, "no longer running") {
			t.Fatalf("cancel = %+v err=%v", got, err)
		}
	}

	f1, _ := worker.NewFrame("turn.event", worker.TurnEvent{TurnID: "turn-old", Seq: 1, Event: json.RawMessage(`{"type":"message"}`)})
	f2, _ := worker.NewFrame("turn.started", worker.TurnStarted{TurnID: "turn-started"})
	f3, _ := worker.NewFrame("turn.finish", worker.TurnFinish{TurnID: "turn-finished", Status: worker.TurnOK})
	expectCancel(f1, "turn-old")
	expectCancel(f2, "turn-started")
	expectCancel(f3, "turn-finished")

	// Replayed unknown turn cancels once across start + events + finish.
	rs, _ := worker.NewFrame("turn.started", worker.TurnStarted{TurnID: "turn-replayed"})
	expectCancel(rs, "turn-replayed")
	for seq := 1; seq <= 5; seq++ {
		ev, _ := worker.NewFrame("turn.event", worker.TurnEvent{TurnID: "turn-replayed", Seq: seq, Event: json.RawMessage(`{"type":"message"}`)})
		if err := node.WriteFrame(ctx, ws, ev); err != nil {
			t.Fatal(err)
		}
	}
	rf, _ := worker.NewFrame("turn.finish", worker.TurnFinish{TurnID: "turn-replayed", Status: worker.TurnOK})
	hb, _ := worker.NewFrame("heartbeat", worker.Heartbeat{WorkerID: "w", At: time.Now().UnixMilli()})
	for _, f := range []worker.Frame{rf, hb} {
		if err := node.WriteFrame(ctx, ws, f); err != nil {
			t.Fatal(err)
		}
	}
	frames := make(chan worker.Frame, 1)
	go func() {
		if f, err := node.ReadFrame(ctx, ws); err == nil {
			frames <- f
		}
	}()
	select {
	case got := <-frames:
		t.Fatalf("replayed unknown turn received extra frame: %+v", got)
	case <-time.After(500 * time.Millisecond):
	}
}
