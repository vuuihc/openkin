// Package worker defines the narrow protocol a Kin Node speaks with its Hub.
package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

const (
	ProtocolVersion = 1
	MaxAgents       = 32
	MaxRoots        = 32
	MaxRootPath     = 4096
	MaxRemoteURL    = 2048
	MaxModels       = 64
	MaxFrameBytes   = 1 << 20
)

// Agent is one agent runtime as the machine that owns it sees it: what is installed there, whether it can run right now, and which models it offers.
type Agent struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
	Kind string `json:"kind,omitempty"`
	// Family groups implementations that drive the same product, so a console can offer one "Claude Code" instead of `claude-code` and `claude-acp` as two unrelated entries.
	Family       string   `json:"family,omitempty"`
	Transport    string   `json:"transport,omitempty"`
	Installed    bool     `json:"installed"`
	Available    bool     `json:"available"`
	Version      string   `json:"version,omitempty"`
	Reason       string   `json:"reason,omitempty"`
	DefaultModel string   `json:"default_model,omitempty"`
	Models       []string `json:"models,omitempty"`
	IsDefault    bool     `json:"is_default,omitempty"`
	// PermissionModes are the modes this machine will actually run a dispatched turn in for this agent.
	PermissionModes []string `json:"permission_modes,omitempty"`
}

// Hello is a Node's opening frame, and the device's own account of itself.
type Hello struct {
	Version        int             `json:"version"`
	WorkerID       string          `json:"worker_id"`
	Label          string          `json:"label,omitempty"`
	Platform       string          `json:"platform,omitempty"`
	Arch           string          `json:"arch,omitempty"`
	KinVersion     string          `json:"kin_version,omitempty"`
	Agents         []Agent         `json:"agents"`
	WorkspaceRoots []WorkspaceRoot `json:"workspace_roots,omitempty"`
	MaxConcurrent  int             `json:"max_concurrent"`
}

// WorkspaceRoot is one directory a Node agreed to work in, and the repository identity of the checkout it sits in when it has one.
type WorkspaceRoot struct {
	Path         string `json:"path"`
	RemoteURL    string `json:"remote_url,omitempty"`
	RelativePath string `json:"relative_path,omitempty"`
}

// RootPath is the directory this root names on the machine that reported it: the checkout, plus the path inside it when the machine works in a...
func (r WorkspaceRoot) RootPath() string {
	absPath := strings.TrimRight(strings.TrimSpace(r.Path), "/\\")
	relative := strings.Trim(strings.TrimSpace(r.RelativePath), "/\\")
	if relative == "" || relative == "." {
		return absPath
	}
	sep := "/"
	if strings.Contains(absPath, `\`) && !strings.Contains(absPath, "/") {
		sep = `\`
		relative = strings.ReplaceAll(relative, "/", `\`)
	}
	return absPath + sep + relative
}

// HelloAck is the Hub's answer: the protocol version it agreed to and how often the Node should check in.
type HelloAck struct {
	Version          int   `json:"version"`
	HeartbeatSeconds int   `json:"heartbeat_seconds"`
	HubTime          int64 `json:"hub_time"`
	// RoutineNotify advertises that this Hub understands the `routine.notify` frame: a Node may report routine results upward so the Hub can fan them out to the phones it registered.
	RoutineNotify bool `json:"routine_notify,omitempty"`
}

type Lease struct {
	ID        string `json:"lease_id"`
	WorkerID  string `json:"worker_id"`
	IssuedAt  int64  `json:"issued_at"`
	ExpiresAt int64  `json:"expires_at"`
}

type Heartbeat struct {
	LeaseID  string `json:"lease_id"`
	WorkerID string `json:"worker_id"`
	At       int64  `json:"at"`
}

type Frame struct {
	Version int             `json:"version"`
	Kind    string          `json:"kind"`
	Data    json.RawMessage `json:"data,omitempty"`
}

var allowedFrameKinds = map[string]bool{
	"hello": true, "hello_ack": true, "heartbeat": true, "error": true,
	"turn.dispatch": true, "turn.event": true, "turn.started": true,
	"turn.finish": true, "turn.cancel": true, "turn.resume": true,
	"approval.request": true, "approval.status": true, "approval.decision": true,
	"query": true, "query.result": true,
	"routine.notify": true, "routine.notify.ack": true,
}

// Routine events a Node can report upward, and which a Hub can understand.
const (
	RoutineEventReport   = "report"
	RoutineEventDisabled = "disabled"
)

// Bounds for a routine.notify frame.
const (
	MaxRoutineNotifyEventID = 128
	MaxRoutineNotifyID      = 200
	MaxRoutineNotifyTitle   = 300
	MaxRoutineNotifyBody    = 2000
)

// RoutineNotify is a Node asking its Hub to ring the phones the Hub registered about a routine result.
type RoutineNotify struct {
	// Event is report (a noteworthy run finished) or disabled (the circuit breaker switched a routine off).
	Event string `json:"event"`
	// EventID is the Node's own identity for this alert.
	EventID string `json:"event_id"`
	// RoutineID names the routine. Required for a disabled alert.
	RoutineID string `json:"routine_id,omitempty"`
	// TaskID names the run that produced a report. Required for a report.
	TaskID string `json:"task_id,omitempty"`
	Title  string `json:"title,omitempty"`
	Body   string `json:"body,omitempty"`
}

// RoutineNotifyAck is the Hub's answer to one accepted routine.notify: "I have it, and will ring the phones best-effort".
type RoutineNotifyAck struct {
	EventID string `json:"event_id"`
}

func (n RoutineNotify) Validate() error {
	switch n.Event {
	case RoutineEventReport:
		if strings.TrimSpace(n.TaskID) == "" {
			return errors.New("routine report requires a task id")
		}
	case RoutineEventDisabled:
		if strings.TrimSpace(n.RoutineID) == "" {
			return errors.New("routine disabled requires a routine id")
		}
	default:
		return fmt.Errorf("routine event must be %q or %q", RoutineEventReport, RoutineEventDisabled)
	}
	if strings.TrimSpace(n.EventID) == "" || len(n.EventID) > MaxRoutineNotifyEventID {
		return fmt.Errorf("event_id is required and at most %d bytes", MaxRoutineNotifyEventID)
	}
	if len(n.RoutineID) > MaxRoutineNotifyID {
		return fmt.Errorf("routine_id exceeds %d bytes", MaxRoutineNotifyID)
	}
	if len(n.TaskID) > MaxRoutineNotifyID {
		return fmt.Errorf("task_id exceeds %d bytes", MaxRoutineNotifyID)
	}
	if strings.ContainsAny(n.TaskID, "/\\?#%\r\n\t ") || n.TaskID == "." || n.TaskID == ".." {
		return errors.New("task_id is not a plain console path segment")
	}
	if len(n.Title) > MaxRoutineNotifyTitle {
		return fmt.Errorf("title exceeds %d bytes", MaxRoutineNotifyTitle)
	}
	if len(n.Body) > MaxRoutineNotifyBody {
		return fmt.Errorf("body exceeds %d bytes", MaxRoutineNotifyBody)
	}
	return nil
}

func (a RoutineNotifyAck) Validate() error {
	if strings.TrimSpace(a.EventID) == "" || len(a.EventID) > MaxRoutineNotifyEventID {
		return fmt.Errorf("event_id is required and at most %d bytes", MaxRoutineNotifyEventID)
	}
	return nil
}

func (h Hello) Validate() error {
	if h.Version != ProtocolVersion {
		return fmt.Errorf("unsupported worker protocol version %d", h.Version)
	}
	if len(strings.TrimSpace(h.WorkerID)) > 128 {
		return errors.New("worker_id exceeds 128 characters")
	}
	if len(h.Agents) == 0 || len(h.Agents) > MaxAgents {
		return fmt.Errorf("agents must contain 1 to %d entries", MaxAgents)
	}
	if len(h.WorkspaceRoots) > MaxRoots {
		return fmt.Errorf("workspace_roots exceeds %d entries", MaxRoots)
	}
	for i, root := range h.WorkspaceRoots {
		if err := root.Validate(); err != nil {
			return fmt.Errorf("workspace_roots[%d]: %w", i, err)
		}
	}
	if h.MaxConcurrent < 1 || h.MaxConcurrent > 256 {
		return errors.New("max_concurrent must be between 1 and 256")
	}
	seen := make(map[string]struct{}, len(h.Agents))
	for i, agent := range h.Agents {
		id := strings.TrimSpace(agent.ID)
		if id == "" || len(id) > 128 {
			return fmt.Errorf("agents[%d].id is invalid", i)
		}
		if _, ok := seen[id]; ok {
			return fmt.Errorf("duplicate agent %q", id)
		}
		seen[id] = struct{}{}
		if len(agent.Reason) > 512 {
			return fmt.Errorf("agents[%d].reason is too long", i)
		}
		if len(agent.Name) > 128 || len(agent.Family) > 64 || len(agent.Kind) > 32 || len(agent.Transport) > 32 {
			return fmt.Errorf("agents[%d] metadata is too long", i)
		}
		if len(agent.Models) > MaxModels {
			return fmt.Errorf("agents[%d] has too many models", i)
		}
		if len(agent.PermissionModes) > 3 {
			return fmt.Errorf("agents[%d] has too many permission modes", i)
		}
		for _, mode := range agent.PermissionModes {
			switch mode {
			case "default", "accept_edits", "yolo":
			default:
				return fmt.Errorf("agents[%d] has unknown permission mode %q", i, mode)
			}
		}
	}
	return nil
}

func (r WorkspaceRoot) Validate() error {
	path := strings.TrimSpace(r.Path)
	if path == "" {
		return errors.New("path is required")
	}
	if len(path) > MaxRootPath {
		return fmt.Errorf("path exceeds %d bytes", MaxRootPath)
	}
	if !isAbsNodePath(path) {
		return fmt.Errorf("path %q is not absolute", path)
	}
	if len(r.RelativePath) > MaxRootPath {
		return fmt.Errorf("relative_path exceeds %d bytes", MaxRootPath)
	}
	if rel := strings.TrimSpace(r.RelativePath); rel != "" {
		if isAbsNodePath(rel) {
			return fmt.Errorf("relative_path %q is absolute", rel)
		}
		for _, segment := range strings.Split(strings.ReplaceAll(rel, `\`, "/"), "/") {
			if segment == ".." {
				return fmt.Errorf("relative_path %q escapes the checkout", rel)
			}
		}
	}
	if len(r.RemoteURL) > MaxRemoteURL {
		return fmt.Errorf("remote_url exceeds %d bytes", MaxRemoteURL)
	}
	if remote := strings.TrimSpace(r.RemoteURL); remote != "" {
		if strings.ContainsAny(remote, "@\\ \t\n?#") || strings.Contains(remote, "://") ||
			strings.HasPrefix(remote, "/") || strings.HasSuffix(remote, "/") {
			return fmt.Errorf("remote_url %q is not canonical", remote)
		}
	}
	return nil
}

func isAbsNodePath(path string) bool {
	switch {
	case strings.HasPrefix(path, "/"):
		return true
	case strings.HasPrefix(path, `\\`):
		return true
	case len(path) >= 3 && path[1] == ':' && (path[2] == '/' || path[2] == '\\'):
		return true
	default:
		return false
	}
}

func (h Heartbeat) Validate() error {
	if strings.TrimSpace(h.WorkerID) == "" || len(h.WorkerID) > 128 {
		return errors.New("worker_id is required")
	}
	if strings.TrimSpace(h.LeaseID) == "" || len(h.LeaseID) > 128 {
		return errors.New("lease_id is required")
	}
	if h.At <= 0 {
		return errors.New("heartbeat timestamp is required")
	}
	return nil
}

func (a HelloAck) Validate() error {
	if a.Version != ProtocolVersion {
		return fmt.Errorf("unsupported worker protocol version %d", a.Version)
	}
	if a.HeartbeatSeconds < 1 || a.HeartbeatSeconds > 600 {
		return errors.New("heartbeat_seconds must be between 1 and 600")
	}
	return nil
}

func (f Frame) Validate() error {
	if f.Version != ProtocolVersion {
		return fmt.Errorf("unsupported worker protocol version %d", f.Version)
	}
	if !allowedFrameKinds[f.Kind] {
		return fmt.Errorf("unsupported worker frame kind %q", f.Kind)
	}
	if len(f.Data) > MaxFrameBytes {
		return errors.New("worker frame exceeds limit")
	}
	return nil
}

func NewFrame(kind string, data any) (Frame, error) {
	if !allowedFrameKinds[kind] {
		return Frame{}, fmt.Errorf("unsupported worker frame kind %q", kind)
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return Frame{}, fmt.Errorf("encode worker frame: %w", err)
	}
	f := Frame{Version: ProtocolVersion, Kind: kind, Data: raw}
	if err := f.Validate(); err != nil {
		return Frame{}, err
	}
	return f, nil
}
