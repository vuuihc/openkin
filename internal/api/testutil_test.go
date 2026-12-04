package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/hub/workers"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/routines"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
	"github.com/vuuihc/openkin/internal/workspace"
)

const testMasterToken = "aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb"

type testAdapter struct {
	events []adapter.Event
	hold   bool
	end    <-chan adapter.Event
	silent bool
}

type testHandle struct {
	ch       chan adapter.Event
	cancelCh chan struct{}
	once     sync.Once
}

func (h *testHandle) Events() <-chan adapter.Event { return h.ch }
func (h *testHandle) Cancel() error {
	if h.cancelCh != nil {
		h.once.Do(func() { close(h.cancelCh) })
	}
	return nil
}

func (a *testAdapter) Start(ctx context.Context, _ adapter.TaskSpec) (adapter.RunHandle, error) {
	ch := make(chan adapter.Event, 8)
	h := &testHandle{ch: ch, cancelCh: make(chan struct{})}
	go func() {
		defer close(ch)
		if a.hold || a.end != nil || a.silent {
			if !a.silent {
				ch <- adapter.Event{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s","subtype":"init"}`)}
			}
			if a.end != nil {
				select {
				case ev := <-a.end:
					ch <- ev
				case <-ctx.Done():
				case <-h.cancelCh:
				}
				return
			}
			select {
			case <-ctx.Done():
			case <-h.cancelCh:
			}
			return
		}
		for _, ev := range a.events {
			select {
			case ch <- ev:
			case <-ctx.Done():
				return
			}
		}
	}()
	return h, nil
}

func defaultTestAdapter() *testAdapter {
	return &testAdapter{events: []adapter.Event{
		{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s","subtype":"init"}`)},
		{Type: "message", Payload: json.RawMessage(`{"role":"assistant","content":[{"type":"text","text":"ok"}],"partial":false}`)},
		{Type: "result", Payload: json.RawMessage(`{"cost_usd":0.02,"tokens_in":1,"tokens_out":2,"is_error":false}`)},
	}}
}

func newTestServer(t *testing.T) (*Server, string) {
	t.Helper()
	return newTestServerWith(t, nil, nil)
}

func newTestServerWith(t *testing.T, adapters map[string]adapter.Adapter, fn func(*Server)) (*Server, string) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	if adapters == nil {
		adapters = map[string]adapter.Adapter{"claude-code": defaultTestAdapter()}
	}
	eng := task.NewEngineFromAdapters(st, adapters, task.NewBus(), 4)
	t.Cleanup(eng.Close)
	if err := eng.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	s := &Server{
		Store:   st,
		Auth:    remote.NewAuth(testMasterToken),
		Engine:  eng,
		Version: "test",
		Workers: workers.NewRegistry(time.Minute, nil),
	}
	if fn != nil {
		fn(s)
	}
	return s, testMasterToken
}

func accountsOn(s *Server) {
	s.Accounts = auth.New(s.Store, auth.Config{})
}

func newAuthTestServer(t *testing.T) (*Server, string, string) {
	t.Helper()
	s, master := newTestServerWith(t, nil, accountsOn)
	code, err := s.Accounts.IssueBootstrapCode(t.Context())
	if err != nil {
		t.Fatalf("issue bootstrap code: %v", err)
	}
	return s, master, code
}

func newRoutinesTestServer(t *testing.T) (*Server, *store.Store) {
	t.Helper()
	s, _ := newTestServerWith(t, map[string]adapter.Adapter{"kin": defaultTestAdapter()}, func(s *Server) {
		s.Auth = remote.NewAuth("test-token")
		scheduler := &routines.Scheduler{Store: s.Store, Engine: s.Engine, TotalConcurrency: 2}
		s.RunRoutine = scheduler.RunNow
	})
	return s, s.Store
}

func authedReq(t *testing.T, method, path, token string, body any, opts ...func(*http.Request)) *http.Request {
	t.Helper()
	var r io.Reader
	hasJSON := false
	switch v := body.(type) {
	case nil:
	case string:
		if v != "" {
			r = strings.NewReader(v)
			hasJSON = true
		}
	case []byte:
		if len(v) > 0 {
			r = bytes.NewReader(v)
			hasJSON = true
		}
	case io.Reader:
		r = v
	default:
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		r = bytes.NewReader(raw)
		hasJSON = true
	}
	req := httptest.NewRequest(method, path, r)
	if hasJSON {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for _, opt := range opts {
		if opt != nil {
			opt(req)
		}
	}
	return req
}

func doReq(t *testing.T, h http.Handler, req *http.Request) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func doHTTP(t *testing.T, h http.Handler, method, path, token string, body any, opts ...func(*http.Request)) *httptest.ResponseRecorder {
	t.Helper()
	return doReq(t, h, authedReq(t, method, path, token, body, opts...))
}

func mustStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("status = %d, want %d: %s", rec.Code, want, rec.Body.String())
	}
}

func mustJSON[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var out T
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode json: %v (body: %s)", err, rec.Body.String())
	}
	return out
}

func doJSON[T any](t *testing.T, h http.Handler, method, path, token string, body any, want int, opts ...func(*http.Request)) T {
	t.Helper()
	rec := doHTTP(t, h, method, path, token, body, opts...)
	mustStatus(t, rec, want)
	return mustJSON[T](t, rec)
}

func postJSON(t *testing.T, h http.Handler, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	return doHTTP(t, h, http.MethodPost, path, token, body)
}

func getJSON(t *testing.T, h http.Handler, token, path string) *httptest.ResponseRecorder {
	t.Helper()
	return doHTTP(t, h, http.MethodGet, path, token, nil)
}

type authClient struct {
	t      *testing.T
	h      http.Handler
	cookie *http.Cookie
	master string
}

func (c *authClient) from(peer, method, path string, body any, opts ...func(*http.Request)) *httptest.ResponseRecorder {
	c.t.Helper()
	req := authedReq(c.t, method, path, c.master, body, opts...)
	if req.Header.Get("Content-Type") == "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if peer != "" {
		req.RemoteAddr = peer
	}
	if c.cookie != nil {
		req.AddCookie(c.cookie)
	}
	rec := doReq(c.t, c.h, req)
	for _, cookie := range rec.Result().Cookies() {
		if cookie.Name != remote.SessionCookieName {
			continue
		}
		if cookie.MaxAge < 0 || cookie.Value == "" {
			c.cookie = nil
			continue
		}
		c.cookie = cookie
	}
	return rec
}

func (c *authClient) do(method, path string, body any) *httptest.ResponseRecorder {
	return c.from("", method, path, body)
}
func (c *authClient) get(path string) *httptest.ResponseRecorder {
	return c.do(http.MethodGet, path, nil)
}
func (c *authClient) post(path string, body any) *httptest.ResponseRecorder {
	return c.do(http.MethodPost, path, body)
}
func (c *authClient) put(path string, body any) *httptest.ResponseRecorder {
	return c.do(http.MethodPut, path, body)
}
func (c *authClient) del(path string) *httptest.ResponseRecorder {
	return c.do(http.MethodDelete, path, nil)
}

func claimOwner(t *testing.T, c *authClient, code string) {
	t.Helper()
	rec := c.post("/api/auth/bootstrap", map[string]string{
		"code": code, "email": "owner@example.com", "password": "hunter2hunter2", "display_name": "Owner",
	})
	mustStatus(t, rec, http.StatusOK)
	if c.cookie == nil {
		t.Fatal("claiming the hub did not open a session")
	}
}

func invite(t *testing.T, owner *authClient) string {
	t.Helper()
	rec := owner.post("/api/auth/invite", nil)
	mustStatus(t, rec, http.StatusOK)
	body := mustJSON[struct {
		Code      string `json:"code"`
		ExpiresAt int64  `json:"expires_at"`
	}](t, rec)
	if body.Code == "" || body.ExpiresAt == 0 {
		t.Fatalf("invitation missing code or expiry: %s", rec.Body.String())
	}
	return body.Code
}

func joinedMember(t *testing.T, s *Server, code, email string) *authClient {
	t.Helper()
	member := &authClient{t: t, h: s.Handler()}
	rec := member.post("/api/auth/join", map[string]string{
		"code": code, "email": email, "password": "hunter2hunter2", "display_name": "Joiner",
	})
	mustStatus(t, rec, http.StatusOK)
	if member.cookie == nil {
		t.Fatal("joining did not open a session")
	}
	return member
}

func joinMember(t *testing.T, s *Server, handler http.Handler, id, email string) *authClient {
	t.Helper()
	const password = "hunter2hunter2"
	hash, err := auth.HashPassword(password)
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	now := time.Now().UnixMilli()
	if err := s.Store.CreateUserWithIdentity(t.Context(),
		store.User{ID: id, Email: email, DisplayName: "Member", CreatedAt: now},
		store.UserIdentity{
			ID: id + "-identity", UserID: id,
			Provider: store.ProviderPassword, Subject: email,
			SecretHash: hash, Label: "password", CreatedAt: now,
		}); err != nil {
		t.Fatalf("create member account: %v", err)
	}
	member := &authClient{t: t, h: handler}
	mustStatus(t, member.post("/api/auth/login", map[string]string{"email": email, "password": password}), http.StatusOK)
	if member.cookie == nil {
		t.Fatal("member login did not open a session")
	}
	return member
}

func registerProject(t *testing.T, s *Server, id string) string {
	t.Helper()
	dir := t.TempDir()
	if err := s.Store.InsertProject(context.Background(), store.Project{
		ID: id, Name: id, Mode: store.ProjectModeShip, Status: "active", OnePagerRel: "ONEPAGER.md",
	}, []string{dir}); err != nil {
		t.Fatalf("register project %s: %v", id, err)
	}
	return dir
}

func seedDeviceCred(t *testing.T, s *Server, id, token string) {
	t.Helper()
	if err := s.Store.InsertDeviceCredential(t.Context(), store.DeviceCredential{
		ID: id, TokenHash: remote.HashToken(token), Label: "phone", CreatedAt: time.Now().UnixMilli(),
	}); err != nil {
		t.Fatalf("insert device credential: %v", err)
	}
}

func seedTask(t *testing.T, st *store.Store, id string, edit ...func(*store.Task)) store.Task {
	t.Helper()
	row := store.Task{
		ID: id, Title: id, Agent: "claude-code", Cwd: "/tmp", Prompt: "p",
		Status: "succeeded", CreatedAt: store.NowMilli(),
	}
	for _, fn := range edit {
		fn(&row)
	}
	if err := st.InsertTask(context.Background(), row); err != nil {
		t.Fatalf("insert task %s: %v", id, err)
	}
	return row
}

func pairDevice(t *testing.T, h http.Handler, master string) (string, string) {
	t.Helper()
	session := doJSON[pairingSessionResponse](t, h, http.MethodPost, "/api/pairing/sessions", master, map[string]string{"label": "worker"}, http.StatusCreated)
	exchange := doJSON[pairingExchangeResponse](t, h, http.MethodPost, "/api/pairing/exchange", "", map[string]string{"secret": session.Secret}, http.StatusCreated)
	if exchange.Token == "" || exchange.DeviceID == "" {
		t.Fatalf("invalid exchange: %+v", exchange)
	}
	return exchange.Token, exchange.DeviceID
}

func machinesServer(t *testing.T) (*Server, string, *node.Connections) {
	t.Helper()
	return machinesServerWith(t, nil)
}

func machinesServerWith(t *testing.T, before func(*Server)) (*Server, string, *node.Connections) {
	t.Helper()
	s, master := newTestServer(t)
	if before != nil {
		before(s)
	}
	conns := node.NewConnections(nil)
	s.Nodes = conns
	s.Queries = node.NewQueries()
	s.NodeFrames = node.RouteFrame(nil, nil, s.Queries)
	s.BindGitHubMachines()
	return s, master, conns
}

func remoteHub(t *testing.T, onEnded ...func(*node.Turns, node.Sender)) (*Server, string, *node.Connections, *node.Turns) {
	t.Helper()
	turns := node.NewTurns()
	turns.ReconnectGrace = 200 * time.Millisecond
	conns := node.NewConnections(func(sender node.Sender) {
		for _, hook := range onEnded {
			hook(turns, sender)
		}
		turns.Abandon(sender)
	})
	s, master := newTestServerWith(t, map[string]adapter.Adapter{}, func(s *Server) {
		s.Engine.SetWorkspaceRuntime(workspace.NewManager(t.TempDir()))
		s.Engine.SetRemoteRunner("hub-machine", func(stored store.Task, _ string) (adapter.Adapter, error) {
			return &node.Adapter{Conns: conns, Turns: turns, DeviceID: stored.ExecutingDeviceID}, nil
		})
		s.DesktopID = "hub-machine"
		s.Nodes = conns
		s.NodeFrames = turns.RouteFrame
	})
	return s, master, conns, turns
}

func hubWith(t *testing.T, before func(*Server), setup func(*node.Responder), roots ...string) (*Server, http.Handler, string, string) {
	t.Helper()
	s, master, conns := machinesServerWith(t, before)
	h := s.Handler()
	hub := httptest.NewServer(h)
	t.Cleanup(hub.Close)
	deviceToken, deviceID := pairDevice(t, h, master)
	responder := &node.Responder{Roots: roots}
	if len(roots) > 0 {
		responder.Workspace = workspace.NewManager(roots[0])
	}
	if setup != nil {
		setup(responder)
	}
	runResponder(t, hub.URL, deviceToken, responder)
	awaitConnected(t, conns, deviceID)
	return s, h, master, deviceID
}

func testHello() worker.Hello {
	return worker.Hello{
		Version:    worker.ProtocolVersion,
		WorkerID:   "studio",
		Label:      "studio",
		Platform:   "darwin",
		Arch:       "arm64",
		KinVersion: "test",
		Agents: []worker.Agent{
			{ID: "claude-code", Installed: true, Available: true, IsDefault: true},
			{ID: "codex", Installed: true, Available: false, Reason: "not signed in"},
		},
		WorkspaceRoots: []worker.WorkspaceRoot{{Path: "/code/kin"}},
		MaxConcurrent:  4,
	}
}

func helloFunc(h worker.Hello) func() worker.Hello { return func() worker.Hello { return h } }

func nodeHello(roots ...string) worker.Hello {
	hello := testHello()
	hello.WorkspaceRoots = make([]worker.WorkspaceRoot, 0, len(roots))
	for _, root := range roots {
		hello.WorkspaceRoots = append(hello.WorkspaceRoots, worker.WorkspaceRoot{Path: root})
	}
	return hello
}

func startResponder(t *testing.T, hubURL, deviceToken string, roots ...string) {
	t.Helper()
	runResponder(t, hubURL, deviceToken, &node.Responder{Roots: roots})
}

func runResponder(t *testing.T, hubURL, deviceToken string, responder *node.Responder) {
	t.Helper()
	responder.Warn = func(format string, args ...any) { t.Logf("node: "+format, args...) }
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go func() {
		_ = node.Run(ctx, node.ClientConfig{
			HubURL:  hubURL,
			Token:   deviceToken,
			Hello:   helloFunc(testHello()),
			OnFrame: responder.Handle,
			OnReady: responder.SetSender,
			Warn:    func(format string, args ...any) { t.Logf("node: "+format, args...) },
		})
	}()
}

type e2eRunners struct{ agent adapter.Adapter }

func (r e2eRunners) Runnable(_ context.Context, agentID string) (adapter.Adapter, error) {
	if agentID != "claude-code" {
		return nil, fmt.Errorf("%s is not installed on this machine", agentID)
	}
	return r.agent, nil
}

func startRunners(t *testing.T, hubURL, deviceToken string, roots []string, runners node.Runners) *node.Executor {
	t.Helper()
	executor := &node.Executor{Runners: runners, Roots: roots}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go func() {
		_ = node.Run(ctx, node.ClientConfig{
			HubURL:  hubURL,
			Token:   deviceToken,
			Hello:   helloFunc(nodeHello(roots...)),
			OnFrame: func(_ context.Context, frame worker.Frame) error { return executor.Handle(ctx, frame) },
			OnReady: executor.SetSender,
			Warn:    func(format string, args ...any) { t.Logf("node: "+format, args...) },
		})
	}()
	return executor
}

func awaitUntil(t *testing.T, timeout time.Duration, desc string, fn func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if fn() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out after %s: %s", timeout, desc)
}

func awaitConnected(t *testing.T, conns *node.Connections, deviceID string) {
	t.Helper()
	awaitUntil(t, 10*time.Second, "device connected", func() bool { return conns.Connected(deviceID) })
}

func createTask(t *testing.T, h http.Handler, token string, body map[string]any) store.Task {
	t.Helper()
	return doJSON[store.Task](t, h, http.MethodPost, "/api/tasks", token, body, http.StatusCreated)
}

func awaitTaskStatus(t *testing.T, s *Server, taskID, want string) store.Task {
	t.Helper()
	var last store.Task
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		if stored, err := s.Store.GetTask(context.Background(), taskID); err == nil {
			last = stored
			if stored.Status == want {
				return stored
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	events, _ := s.Store.ListEvents(context.Background(), taskID, 0)
	t.Fatalf("task status = %q, want %q (events: %+v)", last.Status, want, events)
	return store.Task{}
}

func treeOf(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	for _, dir := range []string{"kin", "notes"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	mustWriteFile(t, filepath.Join(root, "README.md"), "x")
	return root
}

const guestSessionToken = "guest-session"

func guestSession(t *testing.T, s *Server) {
	t.Helper()
	s.Auth.SetSessionLookup(func(_ context.Context, token string) (remote.Principal, bool) {
		if token != guestSessionToken {
			return remote.Principal{}, false
		}
		return remote.Principal{Kind: remote.PrincipalUser, UserID: "user-2", Role: store.RoleMember}, true
	})
}

func guestCookie() *http.Cookie {
	return &http.Cookie{Name: remote.SessionCookieName, Value: guestSessionToken}
}

func mustWriteFile(t *testing.T, name, content string) {
	t.Helper()
	mustWriteBytes(t, name, []byte(content))
}

func mustWriteBytes(t *testing.T, name string, content []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, content, 0o644); err != nil {
		t.Fatal(err)
	}
}

func requireGitBin(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not available")
	}
}

func gitRun(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(),
		"GIT_TERMINAL_PROMPT=0",
		"GIT_AUTHOR_NAME=Kin Test",
		"GIT_AUTHOR_EMAIL=kin@test",
		"GIT_COMMITTER_NAME=Kin Test",
		"GIT_COMMITTER_EMAIL=kin@test",
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func gitOutput(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("git %s: %v", strings.Join(args, " "), err)
	}
	return strings.TrimSpace(string(out))
}

func initRepo(t *testing.T, dir string) {
	t.Helper()
	gitRun(t, dir, "init", "-b", "main")
	t.Cleanup(func() { removeGitDirForTest(filepath.Join(dir, ".git")) })
	gitRun(t, dir, "config", "user.email", "kin@test")
	gitRun(t, dir, "config", "user.name", "Kin Test")
	gitRun(t, dir, "config", "gc.auto", "0")
	gitRun(t, dir, "config", "maintenance.auto", "false")
	mustWriteFile(t, filepath.Join(dir, "README"), "hi\n")
	gitRun(t, dir, "add", "README")
	gitRun(t, dir, "commit", "-m", "init")
	gitRun(t, dir, "branch", "dev")
}

func removeGitDirForTest(path string) {
	for i := 0; i < 5; i++ {
		_ = filepath.WalkDir(path, func(p string, _ os.DirEntry, err error) error {
			if err == nil {
				_ = os.Chmod(p, 0o700)
			}
			return nil
		})
		if err := os.RemoveAll(path); err == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	_ = os.RemoveAll(path)
}
