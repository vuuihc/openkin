package server

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/acp"
	"github.com/vuuihc/openkin/internal/adapter/claudecode"
	"github.com/vuuihc/openkin/internal/agent"
)

type providerCatalogStub struct{ err error }

func (c providerCatalogStub) List(context.Context, agent.SessionQuery) ([]agent.SessionInfo, error) {
	return nil, c.err
}
func (c providerCatalogStub) Inspect(context.Context, string) (agent.SessionInfo, error) {
	return agent.SessionInfo{}, c.err
}
func (c providerCatalogStub) ReadHistory(context.Context, string, agent.HistoryQuery) (agent.HistoryPage, error) {
	return agent.HistoryPage{}, c.err
}

func TestAgentBinaryResolutionAndRegistry(t *testing.T) {
	ctx := context.Background()
	home := t.TempDir()
	bin := filepath.Join(home, ".local", "bin", "claude")
	_ = os.MkdirAll(filepath.Dir(bin), 0o755)
	_ = os.WriteFile(bin, []byte("#!/bin/sh\nprintf '2.0.0'\n"), 0o755)
	t.Setenv("HOME", home)
	t.Setenv("PATH", "/usr/bin:/bin")
	t.Setenv("KIN_CLAUDE_BIN", "")

	known := []string{filepath.Join(home, ".claude", "local", "claude"), bin, "/opt/homebrew/bin/claude", "/usr/local/bin/claude"}
	if got, err := resolveAgentBinary("claude", "KIN_CLAUDE_BIN", known...); err != nil || got != bin {
		t.Fatalf("got=%q err=%v", got, err)
	}
	missingBin := filepath.Join(t.TempDir(), "missing", "claude")
	_, missErr := resolveAgentBinary("claude", "KIN_CLAUDE_BIN", missingBin)
	if missErr == nil || !strings.Contains(missErr.Error(), missingBin) {
		t.Fatalf("missErr=%v", missErr)
	}

	reg, err := buildAgentRegistry(ctx, "http://127.0.0.1:7777", nil, "test")
	if err != nil {
		t.Fatal(err)
	}
	cc, ok := reg.Get("claude-code")
	if !ok {
		t.Fatal("claude-code missing")
	}
	if st := cc.Status(ctx); !st.Installed || !st.Available || st.Binary != bin {
		t.Fatalf("status=%+v", st)
	}

	unavail, _ := claudecode.NewPluginFactory(claudecode.PluginConfig{
		LookPath: func(file string) (string, error) { return resolveAgentBinary(file, "KIN_CLAUDE_BIN", missingBin) },
	}).Open(ctx)
	if st := unavail.Status(ctx); st.Installed || st.Available || !strings.Contains(st.Reason, missingBin) {
		t.Fatalf("unavail=%+v", st)
	}
}

func TestSessionCatalogAndACPAgentConfigs(t *testing.T) {
	for _, tc := range []struct {
		name string
		cat  agent.SessionCatalog
		want agent.ProviderState
	}{
		{"missing", nil, agent.ProviderUnsupported},
		{"healthy", providerCatalogStub{}, agent.ProviderAvailable},
		{"degraded", providerCatalogStub{err: errors.New("root missing")}, agent.ProviderDegraded},
		{"permission", providerCatalogStub{err: os.ErrPermission}, agent.ProviderPermissionRequired},
	} {
		if got, _ := sessionCatalogState(tc.cat); got != tc.want {
			t.Fatalf("%s: got=%q want %q", tc.name, got, tc.want)
		}
	}

	t.Setenv("KIN_ACP_PI_BIN", "/opt/pi-acp")
	t.Setenv("KIN_ACP_PI_ARGS", "--verbose --profile team")
	t.Setenv("KIN_ACP_CLAUDE_BIN", "/opt/claude-agent-acp")
	t.Setenv("KIN_ACP_CODEX_BIN", "")
	t.Setenv("KIN_ACP_CODEX_ARGS", "")

	cfgs := acpAgentConfigs()
	factories := make([]agent.Factory, len(cfgs))
	byID := map[string]acp.PluginConfig{}
	for i, c := range cfgs {
		factories[i] = acp.NewPluginFactory(c)
		byID[c.ID] = c
	}
	reg, err := agent.Build(context.Background(), factories...)
	if err != nil {
		t.Fatal(err)
	}
	got := reg.IDs()
	slices.Sort(got)
	if !slices.Equal(got, []string{"antigravity-acp", "claude-acp", "codex-acp", "pi-acp"}) {
		t.Fatalf("ids=%v", got)
	}
	if byID["pi-acp"].Binary != "/opt/pi-acp" || !slices.Equal(byID["pi-acp"].Args, []string{"--verbose", "--profile", "team"}) ||
		byID["claude-acp"].Binary != "/opt/claude-agent-acp" || !slices.Equal(byID["claude-acp"].Args, []string{"-y", "@zed-industries/claude-agent-acp@0.23.1"}) ||
		byID["codex-acp"].Binary != "npx" || !slices.Contains(byID["codex-acp"].Args, "@agentclientprotocol/codex-acp@2.3.0") {
		t.Fatalf("overrides=%+v", byID)
	}

	for _, e := range acpAgents {
		if e.Unattended && e.Modes != nil {
			t.Fatalf("%s unattended with modes", e.ID)
		}
		if !e.Unattended && e.Modes != nil {
			for _, m := range []string{adapter.PermissionDefault, adapter.PermissionAcceptEdits, adapter.PermissionYOLO} {
				if e.Modes[m] == "" {
					t.Fatalf("%s missing mode %q", e.ID, m)
				}
			}
		}
	}
}
