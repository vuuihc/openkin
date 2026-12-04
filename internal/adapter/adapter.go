// Package adapter defines the agent-process interface (spec §4).
package adapter

import (
	"context"
	"encoding/json"
)

// Adapter launches an agent process for a task.
type Adapter interface {
	// Start launches the agent process for a task and returns a handle.
	Start(ctx context.Context, spec TaskSpec) (RunHandle, error)
}

// RunHandle is a running agent process.
type RunHandle interface {
	Events() <-chan Event // closed when the process exits
	Cancel() error        // SIGTERM, then SIGKILL after 5s
}

// Event is a structured update from an agent run.
type Event struct {
	Type    string // task_started | message | tool_use | approval_requested | usage | result | raw_output | error
	Payload json.RawMessage
}

// ExecutionRef is the immutable identity of one concrete adapter process run under a parent Task.
type ExecutionRef struct {
	ID    string // opaque, log-safe execution id (ULID)
	Step  int    // 1-based plan step; 0 = unset
	Agent string // agent id for this run (worker or host)
	Model string // optional model for this run
	// ProviderID is the resolved provider profile id for routing attribution.
	ProviderID string `json:"provider_id,omitempty"`
}

// ProviderConfig carries the resolved provider runtime configuration to the adapter.
type ProviderConfig struct {
	Kind    string // openai-compatible | anthropic-compatible | ...
	BaseURL string
	APIKey  string
	Model   string
}

// TaskSpec describes a task to start.
type TaskSpec struct {
	ID             string
	Agent          string
	Cwd            string
	Prompt         string
	Model          string
	SessionRef     string // non-empty → resume
	PermissionMode string // default | accept_edits | yolo (see Permission* constants)
	Execution      ExecutionRef
	RunMeta        RunMetadata
	// ProviderCfg is the resolved routing provider config when a specific provider has been selected via auto/manual routing.
	ProviderCfg *ProviderConfig
}
