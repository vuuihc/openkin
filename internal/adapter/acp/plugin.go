package acp

import (
	"context"
	"fmt"
	"net/http"
	"os/exec"
	"strings"

	"github.com/vuuihc/openkin/internal/agent"
)

// PluginConfig configures one ACP agent.
type PluginConfig struct {
	// ID and Name are the agent's identity in Kin. Empty means "acp".
	ID   string
	Name string
	// Binary is the executable that speaks ACP over stdio.
	Binary string
	// Args are passed to the binary on every start.
	Args     []string
	LookPath func(file string) (string, error)

	// Modes bridges Kin's permission modes to this agent's own mode ids.
	Modes map[string]string
	// Unattended marks an agent with no approval channel: it runs every tool call without asking, so no mode can gate it and the ceiling says so.
	Unattended bool
	// AcceptEditsBypasses marks an agent whose graded rung approves everything measured, so its accept_edits turn is reported to the node as a...
	AcceptEditsBypasses bool

	// DaemonURL and Token are this machine's own daemon — the approval inbox the agent's questions go into.
	DaemonURL  string
	Token      string
	TokenFunc  func() string
	HTTPClient *http.Client
	Version    string
}

// PluginFactory registers one ACP agent.
type PluginFactory struct {
	cfg PluginConfig
}

// NewPluginFactory returns an ACP plugin factory.
func NewPluginFactory(cfg PluginConfig) *PluginFactory {
	return &PluginFactory{cfg: cfg}
}

// Descriptor implements agent.Factory.
func (f *PluginFactory) Descriptor() agent.Descriptor {
	return agent.Descriptor{
		ID:       f.agentID(),
		Name:     f.agentName(),
		Kind:     agent.KindCLI,
		Priority: 40,
		Capabilities: []agent.Capability{
			agent.CapabilityRun,
			agent.CapabilityResume,
			agent.CapabilityTools,
			agent.CapabilityApprovals,
		},
	}
}

// Open implements agent.Factory.
func (f *PluginFactory) Open(context.Context) (agent.Registration, error) {
	bin := f.binary()
	look := f.cfg.LookPath
	if look == nil {
		look = exec.LookPath
	}
	runner := New(bin)
	runner.Args = f.args()
	runner.LookPath = look
	runner.Modes = f.cfg.Modes
	runner.Unattended = f.cfg.Unattended
	runner.AcceptEditsBypasses = f.cfg.AcceptEditsBypasses
	runner.DaemonURL = f.cfg.DaemonURL
	runner.Token = f.cfg.Token
	runner.TokenFunc = f.cfg.TokenFunc
	runner.HTTPClient = f.cfg.HTTPClient
	runner.Version = f.cfg.Version

	return agent.Registration{
		Descriptor: f.Descriptor(),
		Runner:     runner,
		Status: func(context.Context) agent.Status {
			path, err := look(bin)
			if err != nil {
				return agent.Status{
					Installed: false,
					Available: false,
					Reason:    fmt.Sprintf("ACP agent %q not found (%v)", bin, err),
				}
			}
			return agent.Status{Installed: true, Available: true, Binary: path}
		},
		Models: func(context.Context) agent.ModelList {
			return agent.ModelList{Source: "none", Status: "default_only"}
		},
	}, nil
}

func (f *PluginFactory) agentID() string {
	if id := strings.TrimSpace(f.cfg.ID); id != "" {
		return id
	}
	return "acp"
}

func (f *PluginFactory) agentName() string {
	if name := strings.TrimSpace(f.cfg.Name); name != "" {
		return name
	}
	return "ACP"
}

// binary is the executable this factory starts: what the caller configured, or
// the ACP agent that is most often installed when the config names nothing.
func (f *PluginFactory) binary() string {
	if bin := strings.TrimSpace(f.cfg.Binary); bin != "" {
		return bin
	}
	return "codex-acp"
}

// args are the flags the agent needs to start.
func (f *PluginFactory) args() []string {
	return f.cfg.Args
}

var _ agent.Factory = (*PluginFactory)(nil)
