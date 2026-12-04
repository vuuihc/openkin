package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

type fakeRunner struct {
	name      string
	onCall    func(string)
	responses map[string][]byte
	links     map[string]string
	errs      map[string]error
	calls     []string
	queries   [][][2]string
}

func (f *fakeRunner) Name() string { return f.name }

func (f *fakeRunner) apiGet(_ context.Context, path string, query [][2]string) ([]byte, error) {
	body, _, err := f.answer(path, query)
	return body, err
}

func (f *fakeRunner) apiGetWithHeaders(_ context.Context, path string, query [][2]string) ([]byte, string, error) {
	return f.answer(path, query)
}

func (f *fakeRunner) answer(path string, query [][2]string) ([]byte, string, error) {
	if f.onCall != nil {
		f.onCall(path)
	}
	f.calls = append(f.calls, path)
	f.queries = append(f.queries, query)
	key := path
	for _, kv := range query {
		if kv[0] == "page" {
			key = path + "?page=" + kv[1]
		}
	}
	if err, ok := f.errs[key]; ok {
		return nil, "", err
	}
	if body, ok := f.responses[key]; ok {
		return body, f.links[key], nil
	}
	return nil, "", fmt.Errorf("unexpected path %s", path)
}

type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func newTestClock() *testClock { return &testClock{now: time.Now()} }

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func number(n int) *int { return &n }

func testTarget() Target {
	return Target{TaskID: "01PRSERVICE000000000000001", Repo: Repo{Owner: "owner", Name: "repo"}, Branch: "kin/task/1/g1"}
}

func newTestService(t *testing.T, reader apiRunner) (*Service, *store.Store) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := NewService(st)
	svc.anon = reader
	svc.ghRetryAfter = svc.now().Add(24 * time.Hour)
	svc.ghReason = "disabled for test"
	return svc, st
}

func seedWatchedTask(t *testing.T, st *store.Store, taskID string) {
	t.Helper()
	if err := st.InsertTask(context.Background(), store.Task{
		ID: taskID, Title: "pr fixture", Agent: "claude-code", Cwd: "/tmp", Prompt: "p",
		Status: "succeeded", CreatedAt: store.NowMilli(),
	}); err != nil {
		t.Fatal(err)
	}
}

func seedTaskWithWorkspace(t *testing.T, st *store.Store, taskID string) string {
	t.Helper()
	dir := t.TempDir()
	for _, args := range [][]string{{"init", "--quiet"}, {"remote", "add", "origin", "git@github.com:owner/repo.git"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Skipf("git %v: %v (%s)", args, err, out)
		}
	}
	ctx := context.Background()
	if err := st.InsertTask(ctx, store.Task{
		ID: taskID, Title: "pr", Agent: "kin", Cwd: dir, Prompt: "pr", Status: "running", CreatedAt: time.Now().UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	branch := fmt.Sprintf("kin/task/%s/g1", taskID)
	if err := st.InsertWorkspace(ctx, store.WorkspaceGeneration{
		ID: taskID + "-w1", TaskID: taskID, Generation: 1, State: "ready",
		SourceRoot: dir, Scope: ".", WorkspaceBranch: branch, TargetBranch: "main",
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetCurrentWorkspace(ctx, taskID, taskID+"-w1"); err != nil {
		t.Fatal(err)
	}
	return branch
}

func fakeGH(t *testing.T, script string) GHClient {
	t.Helper()
	path := filepath.Join(t.TempDir(), "gh")
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return GHClient{Bin: GHBinary{Path: path}}
}

type fakeMachines struct {
	runsElsewhere bool
	dir           string
	dirErr        error
	answer        worker.PRObserveResult
	answerErr     error
	asked         []worker.PRObserveParams
	devices       []string
}

func (m *fakeMachines) RunsElsewhere(store.Task) bool { return m.runsElsewhere }

func (m *fakeMachines) RemoteWorkspaceCwd(_ context.Context, _ store.Task) (string, bool, error) {
	if m.dirErr != nil {
		return "", true, m.dirErr
	}
	return m.dir, true, nil
}

func (m *fakeMachines) Ask(_ context.Context, device, method string, params, out any) error {
	m.devices = append(m.devices, device)
	if method != worker.QueryPRObserve {
		return errors.New("unexpected method " + method)
	}
	asked, _ := params.(worker.PRObserveParams)
	m.asked = append(m.asked, asked)
	if m.answerErr != nil {
		return m.answerErr
	}
	raw, err := json.Marshal(m.answer)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

func remoteTask(t *testing.T, st *store.Store, repo, branch string) {
	t.Helper()
	if err := st.InsertTask(context.Background(), store.Task{
		ID: "remote-task", Title: "over there", Agent: "claude-code", Cwd: "/Users/x/work/app",
		Prompt: "p", Status: "running", CreatedAt: store.NowMilli(), ExecutingDeviceID: "node-1",
		WorkspaceRepo: repo, WorkspaceBranch: branch,
	}); err != nil {
		t.Fatal(err)
	}
}
