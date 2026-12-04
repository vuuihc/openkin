package task

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
)

func recordDevice(t *testing.T, st *store.Store, id string) {
	t.Helper()
	if err := st.RecordDeviceHello(context.Background(), id, store.Device{Label: id}, nil, 1000); err != nil {
		t.Fatal(err)
	}
}

func runGitTest(t *testing.T, gitPath, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command(gitPath, args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null", "GIT_TERMINAL_PROMPT=0")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %s: %v: %s", strings.Join(args, " "), err, out)
	}
}

func sameTestPath(a, b string) bool {
	clean := func(p string) string {
		if r, err := filepath.EvalSymlinks(p); err == nil {
			return r
		}
		return filepath.Clean(p)
	}
	return clean(a) == clean(b)
}

func TestRemoteAnchorDispatchAndResolution(t *testing.T) {
	ctx := context.Background()
	const remote = "github.com/vuuihc/openkin"

	t.Run("dispatches to executing machines resolved path", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		recordDevice(t, st, "laptop")
		recordDevice(t, st, "studio")
		for dev, checkout := range map[string]string{"laptop": "/code/openkin", "studio": "/Users/studio/code/openkin"} {
			if err := st.RecordDeviceWorkspaceRoots(ctx, dev, []store.ReportedRoot{{Path: checkout, RemoteURL: remote, RelativePath: store.AnchorRepoRoot}}, 1000); err != nil {
				t.Fatal(err)
			}
		}
		remoteAd := &fakeAdapter{events: successEvents()}
		e.SetRemoteRunner("hub-machine", func(store.Task, string) (adapter.Adapter, error) { return remoteAd, nil })

		created := mustCreate(t, e, CreateRequest{Cwd: "/code/openkin/internal/task", Prompt: "carry on", ExecutingDeviceID: "laptop"})
		waitStatus(t, e, created.ID, StatusSucceeded, 5*time.Second)
		anchor, err := st.GetWorkspaceAnchor(ctx, created.WorkspaceAnchorID)
		if err != nil || anchor.Kind != store.AnchorGitRemote || anchor.RemoteURL != remote || anchor.RelativePath != "internal/task" {
			t.Fatalf("anchor=%+v err=%v", anchor, err)
		}
		if specs := remoteAd.startedSpecs(); len(specs) != 1 || specs[0].Cwd != "/code/openkin/internal/task" {
			t.Fatalf("laptop specs=%+v", specs)
		}

		dev := "studio"
		if err := st.UpdateTask(ctx, created.ID, store.TaskPatch{ExecutingDeviceID: &dev}); err != nil {
			t.Fatal(err)
		}
		if _, err := e.FollowUp(ctx, created.ID, "and now here"); err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, created.ID, StatusSucceeded, 5*time.Second)
		if specs := remoteAd.startedSpecs(); len(specs) != 2 || specs[1].Cwd != "/Users/studio/code/openkin/internal/task" {
			t.Fatalf("studio specs=%+v", specs)
		}
	})

	t.Run("fails when target device cannot resolve anchor", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		recordDevice(t, st, "laptop")
		recordDevice(t, st, "nas")
		if err := st.RecordDeviceWorkspaceRoots(ctx, "laptop", []store.ReportedRoot{{Path: "/code/openkin", RemoteURL: remote, RelativePath: store.AnchorRepoRoot}}, 1000); err != nil {
			t.Fatal(err)
		}
		remoteAd := &fakeAdapter{events: successEvents()}
		e.SetRemoteRunner("hub-machine", func(store.Task, string) (adapter.Adapter, error) { return remoteAd, nil })

		created := mustCreate(t, e, CreateRequest{Cwd: "/code/openkin", Prompt: "run it", ExecutingDeviceID: "laptop"})
		waitStatus(t, e, created.ID, StatusSucceeded, 5*time.Second)
		dev := "nas"
		_ = st.UpdateTask(ctx, created.ID, store.TaskPatch{ExecutingDeviceID: &dev})
		if _, err := e.FollowUp(ctx, created.ID, "hello"); err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, created.ID, StatusFailed, 5*time.Second)
		if remoteAd.startCount() != 1 {
			t.Fatalf("ran on nas unexpectedly: %d", remoteAd.startCount())
		}
		for _, want := range []string{"cannot resolve", remote, "laptop"} {
			if reportsNaming(t, st, created.ID, 0, want) == 0 {
				t.Fatalf("error missing %q", want)
			}
		}
	})

	t.Run("tasks without anchor keep path and note missing identity", func(t *testing.T) {
		for _, path := range []string{"/srv/scratch", "/code/scratch"} {
			e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
			recordDevice(t, st, "laptop")
			remoteAd := &fakeAdapter{events: successEvents()}
			e.SetRemoteRunner("hub-machine", func(store.Task, string) (adapter.Adapter, error) { return remoteAd, nil })
			created := mustCreate(t, e, CreateRequest{Cwd: path, Prompt: "run it", ExecutingDeviceID: "laptop"})
			waitStatus(t, e, created.ID, StatusSucceeded, 5*time.Second)
			if created.WorkspaceAnchorID != "" || remoteAd.startedSpecs()[0].Cwd != path {
				t.Fatalf("created=%+v specs=%+v", created, remoteAd.startedSpecs())
			}
			var noted bool
			for _, ev := range listEvents(t, st, created.ID) {
				if ev.Type == "meta" && strings.Contains(string(ev.Payload), "no workspace identity") &&
					strings.Contains(string(ev.Payload), "laptop") && strings.Contains(string(ev.Payload), path) {
					noted = true
				}
			}
			if !noted {
				t.Fatal("missing no-workspace-identity meta note")
			}
		}
	})
}

func TestCreateLocalAnchorsAndDispatchErrors(t *testing.T) {
	ctx := context.Background()
	t.Run("records local git checkout anchor", func(t *testing.T) {
		gitPath, err := exec.LookPath("git")
		if err != nil {
			t.Skip("git not installed")
		}
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		e.SetRemoteRunner("hub-machine", nil)
		if err := st.RegisterLocalDevice(ctx, store.Device{ID: "hub-machine", Label: "hub"}, 1000); err != nil {
			t.Fatal(err)
		}
		repo := t.TempDir()
		runGitTest(t, gitPath, repo, "init")
		runGitTest(t, gitPath, repo, "remote", "add", "origin", "https://github.com/vuuihc/openkin.git")
		sub := filepath.Join(repo, "internal", "task")
		if err := os.MkdirAll(sub, 0o755); err != nil {
			t.Fatal(err)
		}
		created := mustCreate(t, e, CreateRequest{Cwd: sub, Prompt: "work here"})
		anchor, err := st.GetWorkspaceAnchor(ctx, created.WorkspaceAnchorID)
		if err != nil || anchor.Kind != store.AnchorGitRemote || anchor.RemoteURL != "github.com/vuuihc/openkin" || anchor.RelativePath != "internal/task" {
			t.Fatalf("anchor=%+v err=%v", anchor, err)
		}
		if got, ok, err := st.ResolveAnchorPath(ctx, anchor, "hub-machine"); err != nil || !ok || !sameTestPath(got, sub) {
			t.Fatalf("resolve=(%q,%v,%v)", got, ok, err)
		}
		if devices, err := st.DevicesWithAnchor(ctx, anchor); err != nil || len(devices) != 1 || devices[0] != "hub" {
			t.Fatalf("devices=%v err=%v", devices, err)
		}
	})

	t.Run("records plain directory as device path and reports unreadable anchor", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		e.SetRemoteRunner("hub-machine", nil)
		_ = st.RegisterLocalDevice(ctx, store.Device{ID: "hub-machine", Label: "hub"}, 1000)
		created := mustCreate(t, e, CreateRequest{Cwd: t.TempDir(), Prompt: "work here"})
		anchor, err := st.GetWorkspaceAnchor(ctx, created.WorkspaceAnchorID)
		if err != nil || anchor.Kind != store.AnchorDevicePath {
			t.Fatalf("anchor=%+v err=%v", anchor, err)
		}
		recordDevice(t, st, "studio")
		if _, ok, err := st.ResolveAnchorPath(ctx, anchor, "studio"); err != nil || ok {
			t.Fatalf("other device resolved local path: ok=%v err=%v", ok, err)
		}
		if _, err := e.dispatchCwd(ctx, store.Task{ExecutingDeviceID: "studio", WorkspaceAnchorID: "no-such-anchor"}); err == nil || errors.Is(err, errWorkspaceUnresolvable) {
			t.Fatalf("dispatchCwd err=%v", err)
		}
	})
}

func TestForkKeepsWorkspaceIdentityAndHubRestart(t *testing.T) {
	ctx := context.Background()
	t.Run("fork preserves anchor, device, repo and branch", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		recordDevice(t, st, "laptop")
		if err := st.RecordDeviceWorkspaceRoots(ctx, "laptop", []store.ReportedRoot{{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: store.AnchorRepoRoot}}, 1000); err != nil {
			t.Fatal(err)
		}
		remoteAd := &fakeAdapter{events: successEvents()}
		e.SetRemoteRunner("hub-machine", func(store.Task, string) (adapter.Adapter, error) { return remoteAd, nil })

		src := mustCreate(t, e, CreateRequest{Cwd: "/code/openkin/internal/task", Prompt: "start here", ExecutingDeviceID: "laptop"})
		waitStatus(t, e, src.ID, StatusSucceeded, 5*time.Second)
		repo, branch := "github.com/owner/app", "kin/task/7/g1"
		_ = st.UpdateTask(ctx, src.ID, store.TaskPatch{WorkspaceRepo: &repo, WorkspaceBranch: &branch})

		forked, err := e.Fork(ctx, src.ID, ForkRequest{Prompt: "and now this"})
		if err != nil {
			t.Fatal(err)
		}
		if forked.ExecutingDeviceID != "laptop" || forked.WorkspaceAnchorID != src.WorkspaceAnchorID ||
			forked.WorkspaceRepo != repo || forked.WorkspaceBranch != branch {
			t.Fatalf("forked=%+v src=%+v", forked, src)
		}
		waitStatus(t, e, forked.ID, StatusSucceeded, 5*time.Second)
		if specs := remoteAd.startedSpecs(); len(specs) != 2 || specs[1].Cwd != "/code/openkin/internal/task" {
			t.Fatalf("specs=%+v", specs)
		}
	})

	t.Run("hub restart fails remote turn and keeps prior events", func(t *testing.T) {
		local := &fakeAdapter{events: successEvents()}
		_, st := testEngine(t, 4, local)
		recordDevice(t, st, "laptop")
		const id = "01REMOTERUNNINGTASK0000001"
		insertTask(t, st, store.Task{ID: id, Cwd: "/code/openkin", Prompt: "keep going", Status: StatusRunning, ExecutingDeviceID: "laptop"})
		if _, err := st.AppendEvent(ctx, id, "message", []byte(`{"role":"assistant","content":"half done"}`)); err != nil {
			t.Fatal(err)
		}
		e := NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": local}, NewBus(), 4)
		t.Cleanup(e.Close)
		if err := e.Recover(ctx); err != nil {
			t.Fatal(err)
		}
		if settled, _ := e.Get(ctx, id); settled.Status != StatusFailed {
			t.Fatalf("status=%s", settled.Status)
		}
		evs := listEvents(t, st, id)
		if len(evs) != 2 || evs[0].Type != "message" || !strings.Contains(string(evs[0].Payload), "half done") ||
			evs[1].Type != "error" || !strings.Contains(string(evs[1].Payload), "daemon restarted") {
			t.Fatalf("events=%+v", evs)
		}
	})
}
