package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// Bounds on one dispatch.
const (
	MaxTurnID     = 128
	MaxTaskID     = 128
	MaxAgentID    = 128
	MaxSessionRef = 512
	MaxCwd        = 4096
	MaxPrompt     = 256 << 10
	MaxTurnSeq    = 1 << 20

	// MaxAttachments bounds the files one dispatch may carry.
	MaxAttachments = 16
	// MaxResumeTurns bounds the turns one reconnect may claim.
	MaxResumeTurns = 64
	// MaxAttachmentPath is the same ceiling as a working directory: both are addresses on the Hub's filesystem, and the longer one is not more...
	MaxAttachmentPath = MaxCwd
)

// Turn statuses reported by turn.finish.
const (
	TurnOK       = "ok"
	TurnError    = "error"
	TurnCanceled = "canceled"
)

// Dispatch asks a Node to run one turn with one of its agents.
type Dispatch struct {
	TurnID         string `json:"turn_id"`
	TaskID         string `json:"task_id"`
	Agent          string `json:"agent"`
	Model          string `json:"model,omitempty"`
	Cwd            string `json:"cwd,omitempty"`
	Prompt         string `json:"prompt"`
	SessionRef     string `json:"session_ref,omitempty"`
	PermissionMode string `json:"permission_mode,omitempty"`
	// Attachments are the files the prompt refers to that live on the Hub, so the machine that runs the turn can fetch them before the agent starts.
	Attachments []Attachment `json:"attachments,omitempty"`
}

// Attachment names one file twice: by the path the prompt already contains, and by the name the Hub stores it under.
type Attachment struct {
	Path   string `json:"path"`
	Stored string `json:"stored"`
}

func (a Attachment) Validate() error {
	if strings.TrimSpace(a.Path) == "" {
		return errors.New("attachment path is required")
	}
	if len(a.Path) > MaxAttachmentPath {
		return fmt.Errorf("attachment path exceeds %d bytes", MaxAttachmentPath)
	}
	if strings.ContainsAny(a.Path, "\x00\n\r") {
		return fmt.Errorf("attachment path %q contains a control character", a.Path)
	}
	if !SafeAttachmentName(a.Stored) {
		return fmt.Errorf("attachment name %q is not a single safe path element", a.Stored)
	}
	return nil
}

// TurnEvent is one adapter event on its way up.
type TurnEvent struct {
	TurnID string          `json:"turn_id"`
	Seq    int             `json:"seq"`
	Event  json.RawMessage `json:"event"`
}

// TurnStarted is a Node saying it has taken a dispatch and is about to run it.
type TurnStarted struct {
	TurnID string `json:"turn_id"`
}

// TurnFinish ends a turn.
type TurnFinish struct {
	TurnID string `json:"turn_id"`
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

// TurnCancel asks a Node to stop a turn it is running.
type TurnCancel struct {
	TurnID string `json:"turn_id"`
	Reason string `json:"reason,omitempty"`
}

// TurnResume is the first thing a Node says after reconnecting: which turns it still holds.
type TurnResume struct {
	TurnIDs []string `json:"turn_ids"`
}

func (r TurnResume) Validate() error {
	if len(r.TurnIDs) > MaxResumeTurns {
		return fmt.Errorf("turn resume lists %d turns, more than %d", len(r.TurnIDs), MaxResumeTurns)
	}
	seen := make(map[string]bool, len(r.TurnIDs))
	for i, id := range r.TurnIDs {
		if err := bounded(fmt.Sprintf("turn_ids[%d]", i), id, MaxTurnID); err != nil {
			return err
		}
		if seen[id] {
			return fmt.Errorf("turn_ids[%d] repeats %q", i, id)
		}
		seen[id] = true
	}
	return nil
}

func (d Dispatch) Validate() error {
	if err := bounded("turn_id", d.TurnID, MaxTurnID); err != nil {
		return err
	}
	if err := bounded("task_id", d.TaskID, MaxTaskID); err != nil {
		return err
	}
	if err := bounded("agent", d.Agent, MaxAgentID); err != nil {
		return err
	}
	if strings.TrimSpace(d.Prompt) == "" {
		return errors.New("dispatch has no prompt")
	}
	if len(d.Prompt) > MaxPrompt {
		return fmt.Errorf("dispatch prompt exceeds %d bytes", MaxPrompt)
	}
	if err := optional("model", d.Model, MaxAgentID); err != nil {
		return err
	}
	if err := optional("session_ref", d.SessionRef, MaxSessionRef); err != nil {
		return err
	}
	if err := optional("permission_mode", d.PermissionMode, 64); err != nil {
		return err
	}
	if len(d.Cwd) > MaxCwd {
		return fmt.Errorf("dispatch cwd exceeds %d bytes", MaxCwd)
	}
	if len(d.Attachments) > MaxAttachments {
		return fmt.Errorf("dispatch carries %d attachments, more than %d", len(d.Attachments), MaxAttachments)
	}
	seen := make(map[string]bool, len(d.Attachments))
	for i, a := range d.Attachments {
		if err := a.Validate(); err != nil {
			return fmt.Errorf("attachments[%d]: %w", i, err)
		}
		if !strings.Contains(d.Prompt, a.Path) {
			return fmt.Errorf("attachments[%d].path %q does not appear in the prompt", i, a.Path)
		}
		if seen[a.Path] {
			return fmt.Errorf("attachments[%d].path %q is listed twice", i, a.Path)
		}
		seen[a.Path] = true
	}
	return nil
}

func (e TurnEvent) Validate() error {
	if err := bounded("turn_id", e.TurnID, MaxTurnID); err != nil {
		return err
	}
	if e.Seq < 1 || e.Seq > MaxTurnSeq {
		return fmt.Errorf("turn event seq %d is out of range", e.Seq)
	}
	if len(e.Event) == 0 {
		return errors.New("turn event has no payload")
	}
	return nil
}

func (s TurnStarted) Validate() error {
	return bounded("turn_id", s.TurnID, MaxTurnID)
}

func (f TurnFinish) Validate() error {
	if err := bounded("turn_id", f.TurnID, MaxTurnID); err != nil {
		return err
	}
	switch f.Status {
	case TurnOK, TurnError, TurnCanceled:
	default:
		return fmt.Errorf("unknown turn status %q", f.Status)
	}
	if len(f.Error) > 4096 {
		return errors.New("turn finish error exceeds 4096 bytes")
	}
	return nil
}

func (c TurnCancel) Validate() error {
	if err := bounded("turn_id", c.TurnID, MaxTurnID); err != nil {
		return err
	}
	if len(c.Reason) > 512 {
		return errors.New("turn cancel reason exceeds 512 bytes")
	}
	return nil
}

func bounded(field, value string, limit int) error {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return fmt.Errorf("%s is required", field)
	}
	if len(trimmed) > limit {
		return fmt.Errorf("%s exceeds %d bytes", field, limit)
	}
	return nil
}

func optional(field, value string, limit int) error {
	if len(value) > limit {
		return fmt.Errorf("%s exceeds %d bytes", field, limit)
	}
	return nil
}

func chars(field, value string, limit int) error {
	if utf8.RuneCountInString(value) > limit {
		return fmt.Errorf("%s exceeds %d characters", field, limit)
	}
	return nil
}
