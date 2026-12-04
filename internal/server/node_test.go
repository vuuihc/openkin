package server

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

func TestNodeTokensAndOrigins(t *testing.T) {
	t.Run("mints credential on confirmation", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv(remote.StateDirEnv, dir)
		out := captureStdout(t, func() {
			if err := runHubNodeToken("studio", "kin.example.com", strings.NewReader("y\n")); err != nil {
				t.Fatal(err)
			}
		})
		if !strings.Contains(out, "fingerprint") || !strings.Contains(out, "--hub https://kin.example.com") {
			t.Fatalf("out=\n%s", out)
		}
		var token string
		for _, line := range strings.Split(out, "\n") {
			fields := strings.Fields(line)
			for i, f := range fields {
				if f == "--token" && i+1 < len(fields) {
					token = fields[i+1]
				}
			}
		}
		if token == "" {
			t.Fatalf("missing --token in:\n%s", out)
		}
		st, err := store.Open(filepath.Join(dir, "kin.db"))
		if err != nil {
			t.Fatal(err)
		}
		defer st.Close()
		cred, err := st.AuthenticateDevice(context.Background(), remote.HashToken(token), 1000)
		if err != nil || !strings.HasPrefix(cred.ID, "node-") {
			t.Fatalf("cred=%+v err=%v", cred, err)
		}
		dev, err := st.GetDevice(context.Background(), cred.ID)
		if err != nil || dev.Label != "studio" || dev.Reachability != store.ReachabilityUnknown {
			t.Fatalf("dev=%+v err=%v", dev, err)
		}
	})

	t.Run("empty domain placeholder and cancelled confirmation", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv(remote.StateDirEnv, dir)
		out := captureStdout(t, func() {
			if err := runHubNodeToken("", "", strings.NewReader("y\n")); err != nil {
				t.Fatal(err)
			}
		})
		if !strings.Contains(out, "--hub https://") || !strings.Contains(out, ":7777") || !strings.Contains(out, "(node)") {
			t.Fatalf("out=\n%s", out)
		}

		dir2 := t.TempDir()
		t.Setenv(remote.StateDirEnv, dir2)
		for _, ans := range []string{"\n", "", "n\n"} {
			out := captureStdout(t, func() {
				if err := runHubNodeToken("studio", "kin.example.com", strings.NewReader(ans)); err != nil {
					t.Fatal(err)
				}
			})
			if !strings.Contains(out, "Cancelled") || strings.Contains(out, "--token") {
				t.Fatalf("ans=%q out=\n%s", ans, out)
			}
		}
		st, _ := store.Open(filepath.Join(dir2, "kin.db"))
		defer st.Close()
		if creds, err := st.ListDeviceCredentials(context.Background()); err != nil || len(creds) != 0 {
			t.Fatalf("creds=%+v err=%v", creds, err)
		}
	})

	for in, want := range map[string]string{
		"kin.example.com": "https://kin.example.com", "https://kin.example.com": "https://kin.example.com",
		"http://kin.example.com": "https://kin.example.com", "  kin.example.com  ": "https://kin.example.com",
	} {
		if got := hubOrigin(in); got != want {
			t.Errorf("hubOrigin(%q)=%q want %q", in, got, want)
		}
	}
	if got := hubOrigin(""); !strings.HasPrefix(got, "https://") {
		t.Fatalf("hubOrigin('')=%q", got)
	}

	tokDir := t.TempDir()
	if _, err := resolveNodeToken(tokDir, "  "); err == nil {
		t.Fatal("accepted missing token")
	}
	t.Setenv("KIN_NODE_TOKEN", "from-env")
	if got, err := resolveNodeToken(tokDir, ""); err != nil || got != "from-env" {
		t.Fatalf("env=%q err=%v", got, err)
	}
	if got, err := resolveNodeToken(tokDir, "from-flag"); err != nil || got != "from-flag" {
		t.Fatalf("flag=%q err=%v", got, err)
	}
	t.Setenv("KIN_NODE_TOKEN", "")
	_ = os.WriteFile(NodeTokenFile(tokDir), []byte("from-file\n"), 0o600)
	if got, err := resolveNodeToken(tokDir, ""); err != nil || got != "from-file" {
		t.Fatalf("file=%q err=%v", got, err)
	}
	_ = os.WriteFile(NodeTokenFile(tokDir), []byte("\n"), 0o600)
	if _, err := resolveNodeToken(tokDir, ""); err == nil {
		t.Fatal("accepted empty token file")
	}
}

func TestNodeHelloAgentsCatalogAndCeiling(t *testing.T) {
	ctx := context.Background()
	ready := func(context.Context) agent.Status { return agent.Status{Installed: true, Available: true} }
	makeEntry := func(id, name string, prio int, r adapter.Adapter) agent.Entry {
		return agent.Entry{ID: id, Name: name, Priority: prio, Caps: []agent.Capability{agent.CapabilityRun}, Runner: r, Status: ready}
	}

	reg := agent.MustRegistry(makeEntry("claude-code", "Claude Code", 20, stubRunner{}))
	hello := buildNodeHello(ctx, "9.9.9", []string{"/code/a", "/code/b"}, reg, false, "")
	if err := hello.Validate(); err != nil || hello.Label == "" || hello.Version == 0 || hello.KinVersion != "9.9.9" ||
		hello.Platform == "" || hello.Arch == "" || len(hello.WorkspaceRoots) != 2 || hello.WorkspaceRoots[0].Path != "/code/a" ||
		hello.MaxConcurrent <= 0 || len(hello.Agents) != 1 || !hello.Agents[0].Available ||
		hello.Agents[0].Family != "claude" || hello.Agents[0].Transport != agent.TransportNative || !hello.Agents[0].IsDefault ||
		strings.Join(hello.Agents[0].PermissionModes, ",") != "default,accept_edits" {
		t.Fatalf("hello=%+v err=%v", hello, err)
	}

	// Default selection & fallback & filtering unattended.
	defaultOf := func(agents []worker.Agent) (def string, n int) {
		for _, a := range agents {
			if a.IsDefault {
				def = a.ID
				n++
			}
		}
		return def, n
	}
	rAll := agent.MustRegistry(makeEntry("opencode", "OpenCode", 0, stubRunner{}), makeEntry("kin", "Kin", 10, stubRunner{}), makeEntry("claude-code", "Claude Code", 20, stubRunner{}))
	if def, n := defaultOf(buildNodeHello(ctx, "9.9.9", nil, rAll, false, "claude-code").Agents); def != "claude-code" || n != 1 {
		t.Fatalf("configured def=%q n=%d", def, n)
	}
	rBlocked := agent.MustRegistry(
		makeEntry("opencode", "OpenCode", 0, stubRunner{}),
		agent.Entry{ID: "claude-code", Name: "Claude Code", Priority: 20, Caps: []agent.Capability{agent.CapabilityRun}, Runner: stubRunner{}, Status: func(context.Context) agent.Status { return agent.Status{Installed: true} }},
	)
	if def, _ := defaultOf(buildNodeHello(ctx, "9.9.9", nil, rBlocked, false, "claude-code").Agents); def != "opencode" {
		t.Fatalf("fallback def=%q", def)
	}
	rUnatt := agent.MustRegistry(makeEntry("always-yolo", "Always YOLO", 10, unattendedRunner{}), makeEntry("claude-code", "Claude Code", 20, stubRunner{}))
	if def, _ := defaultOf(buildNodeHello(ctx, "9.9.9", nil, rUnatt, false, "always-yolo").Agents); def != "claude-code" {
		t.Fatalf("filtered def=%q", def)
	}
	if _, n := defaultOf(buildNodeHello(ctx, "9.9.9", nil, agent.MustRegistry(makeEntry("always-yolo", "Always YOLO", 10, unattendedRunner{})), false, "").Agents); n != 0 {
		t.Fatalf("unrunnable default count=%d", n)
	}

	// Model catalog clamping.
	opts := make([]agent.ModelOption, worker.MaxModels+6)
	for i := range opts {
		opts[i] = agent.ModelOption{ID: fmt.Sprintf("gw/model-%02d", i)}
	}
	rBig := agent.MustRegistry(agent.Entry{
		ID: "claude-code", Name: "Claude Code", Priority: 20, Caps: []agent.Capability{agent.CapabilityRun}, Runner: stubRunner{}, Status: ready,
		Models: func(context.Context) agent.ModelList { return agent.ModelList{Models: opts, Source: "settings"} },
	})
	hBig := buildNodeHello(ctx, "9.9.9", nil, rBig, false, "")
	if err := hBig.Validate(); err != nil || len(hBig.Agents[0].Models) != worker.MaxModels || hBig.Agents[0].Models[0] != opts[0].ID {
		t.Fatalf("clamped=%+v err=%v", hBig.Agents[0].Models, err)
	}

	// Permission modes & allow-yolo ceiling.
	rMix := agent.MustRegistry(makeEntry("claude-code", "Claude Code", 20, stubRunner{}), makeEntry("pi-acp", "Pi (ACP)", 40, unattendedRunner{}))
	without := nodeAgents(rMix, false, "")
	if !without[0].Available || !without[0].IsDefault || without[1].Available || without[1].Reason == "" || without[1].IsDefault {
		t.Fatalf("without allow-yolo=%+v", without)
	}
	with := nodeAgents(rMix, true, "")
	if !with[1].Available || strings.Join(with[1].PermissionModes, ",") != "default" {
		t.Fatalf("with allow-yolo=%+v", with)
	}

	rModes := agent.MustRegistry(
		makeEntry("claude-code", "Claude Code", 20, stubRunner{}),
		makeEntry("grok", "Grok", 30, bypassingRunner{}),
		makeEntry("pi-acp", "Pi (ACP)", 40, unattendedRunner{}),
	)
	for id, want := range map[string]string{"claude-code": "default,accept_edits,yolo", "grok": "default,yolo", "pi-acp": "default"} {
		if got := strings.Join(agentPermissionModes(rModes, id), ","); got != want {
			t.Errorf("%s modes=%q want %q", id, got, want)
		}
	}
	if agentPermissionModes(rModes, "not-registered") != nil {
		t.Fatal("unregistered agent advertised modes")
	}

	// Executor ceiling wrapping.
	work := t.TempDir()
	exec := &node.Executor{Runners: agentRunners{reg: agent.MustRegistry(makeEntry("opencode", "OpenCode", 10, bypassingRunner{}))}, Roots: []string{work}}
	finishes := make(chan worker.TurnFinish, 2)
	exec.SetSender(func(_ context.Context, frame worker.Frame) error {
		if frame.Kind == "turn.finish" {
			if f, err := node.Decode[worker.TurnFinish](frame); err == nil {
				finishes <- f
			}
		}
		return nil
	})
	frame, _ := worker.NewFrame("turn.dispatch", worker.Dispatch{
		TurnID: "turn-1", TaskID: "task-1", Agent: "opencode", Cwd: work, Prompt: "run", PermissionMode: adapter.PermissionAcceptEdits,
	})
	if err := exec.Handle(ctx, frame); err != nil {
		t.Fatal(err)
	}
	select {
	case fin := <-finishes:
		if fin.Status != worker.TurnError || !strings.Contains(fin.Error, "--allow-yolo") {
			t.Fatalf("finish=%+v", fin)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timeout waiting for turn finish")
	}
}

func TestNodeRootsWorkRootsAndReconnectGrace(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	t.Setenv(remote.StateDirEnv, dir)
	st, err := store.Open(filepath.Join(dir, "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	home := t.TempDir()
	if err := st.InsertProject(ctx, store.Project{ID: "p1", Name: "one", Mode: store.ProjectModeShip, OnePagerRel: "onepager.md", CreatedAt: 1}, []string{home}); err != nil {
		t.Fatal(err)
	}
	roots := nodeRoots(ctx, st, []string{home, "/extra"})
	if len(roots) != 2 || !filepath.IsAbs(roots[0]) || !filepath.IsAbs(roots[1]) || len(nodeRoots(ctx, nil, nil)) != 0 {
		t.Fatalf("roots=%v", roots)
	}

	stateDir := t.TempDir()
	checkoutRoot, wRoots, err := workRoots(ctx, nil, stateDir, ServeFlags{})
	if err != nil || len(wRoots) != 1 || wRoots[0] != checkoutRoot {
		t.Fatalf("workRoots=%q %v err=%v", checkoutRoot, wRoots, err)
	}
	asked, _ := json.Marshal(worker.ListDirsParams{Path: wRoots[0]})
	if ans := (&node.Responder{Roots: wRoots}).Ask(ctx, worker.QueryListDirs, asked); ans.Error != "" {
		t.Fatalf("Responder.Ask=%s", ans.Error)
	}
	if off, r2, err := workRoots(ctx, nil, stateDir, ServeFlags{CheckoutRoot: "off"}); err != nil || off != "" || len(r2) != 0 {
		t.Fatalf("off=(%q,%v,%v)", off, r2, err)
	}

	if node.DefaultReconnectGrace != 5*time.Minute {
		t.Fatalf("DefaultReconnectGrace=%v", node.DefaultReconnectGrace)
	}
	for env, want := range map[string]time.Duration{
		"": node.DefaultReconnectGrace, "90s": 90 * time.Second, "5m": 5 * time.Minute,
		"garbage": node.DefaultReconnectGrace, "0": node.DefaultReconnectGrace, "500ms": node.DefaultReconnectGrace, "2h": node.DefaultReconnectGrace, "-1s": node.DefaultReconnectGrace,
	} {
		t.Setenv("KIN_NODE_RECONNECT_GRACE", env)
		if got := nodeReconnectGrace(); got != want {
			t.Errorf("grace(%q)=%v want %v", env, got, want)
		}
	}
}
